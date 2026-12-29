import type { ActiveProject } from "../../../generated/ActiveProject";
import type { CleaningRuleEffect } from "../../../generated/CleaningRuleEffect";
import type { PreparationBlock } from "../../../generated/PreparationBlock";
import type { PreparationExclusionReport } from "../../../generated/PreparationExclusionReport";
import type { PreparationRule } from "../../../generated/PreparationRule";
import type { PreparationTextSummary } from "../../../generated/PreparationTextSummary";
import type { ProjectSourcePage } from "../../../generated/ProjectSourcePage";
import type { ProjectSource } from "../../../generated/ProjectSource";
import type { SourceSpeakerLabels } from "../../../generated/SourceSpeakerLabels";
import type { SpeakerLabelPlaces } from "../../../generated/SpeakerLabelPlaces";
import type { TextSpeakerLabels } from "../../../generated/TextSpeakerLabels";
import type { WrittenSpeakerLabels } from "../../../generated/WrittenSpeakerLabels";
import type { RepeatedPassageReport } from "../../../generated/RepeatedPassageReport";
import { announceDecision } from "../../../app/decisions";
import { state } from "../../../app/state";
import { effectiveCleaningConfig } from "../cleaning/effective-config";
import { invoke } from "../ipc";
import { normalizeProjectSource, sourceHasExtractedText } from "../sources";
import { replacements, type Decisions, type Item } from "./ranges";
import type { InlineMarkup } from "./rules";

/** Analysis can read native text directly, even before materialisation. */
export function hasText(source: ProjectSource) {
  return sourceHasExtractedText(source) || (source.status === "ready_to_process"
    && source.reason_codes.includes("native_text_available"));
}

export async function inventory(project: ActiveProject) {
  const sources: ProjectSource[] = [];
  while (state.activeProject === project) {
    const page = await invoke<ProjectSourcePage>("query_project_sources_command", {
      rootPath: project.rootPath, query: "", statusFilter: null, kindFilter: null,
      offset: sources.length, limit: 500,
    });
    sources.push(...page.items.map(normalizeProjectSource));
    if (!page.items.length || sources.length >= page.total_count) break;
  }
  return sources;
}

/** The scan of repeated passages ends with an error, and leaves nothing behind. */
export const cancelScan = () => invoke("cancel_repeated_artifacts_command");

/** Each instance owns a single loaded corpus. Only decisions returned by a
 * successful write can supply the digest and ranges for the following edit. */
export class Inspection {
  readonly project: ActiveProject;
  readonly version = state.currentCorpusVersion;
  readonly paths: string[];
  saved: Decisions = new Map();
  notApplied = 0;
  private digest: string | null = null;
  private writes = Promise.resolve();
  private editVersion = 0;
  private labelWrites = 0;
  private pending: { paths: string[]; items: Item[]; chosen: Set<Item>; exclude: boolean }[] = [];

  get projected(): Decisions {
    if (!this.pending.length) return this.saved;
    const result = new Map(this.saved);
    for (const edit of this.pending) {
      for (const { sourcePath, ranges } of replacements(edit.paths, result, edit.items, edit.chosen, edit.exclude))
        result.set(sourcePath, ranges);
    }
    return result;
  }

  get hasPending() { return this.pending.length > 0 || this.labelWrites > 0; }
  async settle() {
    // An edit can be queued while the previous write is still settling.
    let waiting: Promise<void>;
    do { waiting = this.writes; await waiting; } while (waiting !== this.writes);
  }

  get observation() {
    return JSON.stringify([this.editVersion, effectiveCleaningConfig()]);
  }

  constructor(project: ActiveProject, sources: ProjectSource[]) {
    this.project = project;
    this.paths = sources.filter(hasText).map(source => source.path);
  }

  get current() {
    return this.project === state.activeProject && this.version === state.currentCorpusVersion;
  }

  private accept(report: PreparationExclusionReport) {
    if (!this.current) return;
    this.digest = report.digest;
    if (report.digest) this.project.prepareExclusionsDigest = report.digest;
    else delete this.project.prepareExclusionsDigest;
    this.saved = new Map(report.applied.map(({ sourcePath, ranges }) => [sourcePath, ranges]));
    this.notApplied = report.textsNotApplied;
  }

  async read() {
    await this.writes;
    if (!this.current) return;
    const cleaningConfig = effectiveCleaningConfig();
    const report = await invoke<PreparationExclusionReport>("read_prepare_exclusions_command", {
      rootPath: this.project.rootPath, cleaningConfig,
    });
    if (JSON.stringify(cleaningConfig) === JSON.stringify(effectiveCleaningConfig())) this.accept(report);
  }

  change(paths: string[], items: Item[], chosen: Set<Item>, exclude: boolean) {
    const edit = { paths, items, chosen, exclude };
    const before = this.projected;
    const cleaningConfig = effectiveCleaningConfig();
    this.editVersion++;
    this.pending.push(edit);
    const operation = this.writes.then(async () => {
      if (!this.current) return [];
      const exclusions = replacements(paths, this.saved, items, chosen, exclude);
      if (!exclusions.length) return [];
      const cleaningConfig = effectiveCleaningConfig();
      if (this.digest) cleaningConfig.prepare_exclusions_digest = this.digest;
      else delete cleaningConfig.prepare_exclusions_digest;
      const report = await invoke<PreparationExclusionReport>("replace_prepare_exclusions_command", {
        rootPath: this.project.rootPath, cleaningConfig, exclusions,
      });
      this.accept(report);
      return exclusions.map(entry => entry.sourcePath);
    }).finally(() => { this.pending = this.pending.filter(entry => entry !== edit); });
    announceDecision({ command: "replace_prepare_exclusions_command", rootPath: this.project.rootPath, stored: operation,
      args: () => ({ cleaningConfig, exclusions: replacements(paths, before, items, chosen, exclude) }) });
    this.writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  /** Replaces the speaker labels of some texts that are not counted, after the edits before it. */
  changeLabels(labels: SourceSpeakerLabels[]) {
    this.editVersion++;
    this.labelWrites++;
    const operation = this.writes.then(async () => {
      if (!this.current || !labels.length) return [];
      const cleaningConfig = effectiveCleaningConfig();
      if (this.digest) cleaningConfig.prepare_exclusions_digest = this.digest;
      else delete cleaningConfig.prepare_exclusions_digest;
      this.accept(await invoke<PreparationExclusionReport>("replace_speaker_labels_command", {
        rootPath: this.project.rootPath, cleaningConfig, labels,
      }));
      return labels.map(entry => entry.sourcePath);
    }).finally(() => { this.labelWrites--; });
    const cleaningConfig = effectiveCleaningConfig();
    if (labels.length) announceDecision({ command: "replace_speaker_labels_command", rootPath: this.project.rootPath, stored: operation,
      args: () => ({ cleaningConfig, labels }) });
    this.writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  // The project-bound cache resolves persisted exclusions by extraction hash.
  // Sending the same ranges as transient decisions would bypass that guard.
  private request(sourcePaths = this.paths) {
    return { corpusVersion: this.version, cleaningConfig: effectiveCleaningConfig(), sourcePaths, exclusions: [] };
  }

  summaries(paths = this.paths) {
    return invoke<PreparationTextSummary[]>("preparation_text_summaries_command", this.request(paths));
  }

  blocks(sourcePath: string) {
    return invoke<PreparationBlock[]>("preparation_blocks_command", {
      corpusVersion: this.version, cleaningConfig: effectiveCleaningConfig(), sourcePath, ranges: [],
    });
  }

  speakerLabels(sourcePaths = this.paths) {
    return invoke<TextSpeakerLabels[]>("speaker_labels_command", {
      corpusVersion: this.version, cleaningConfig: effectiveCleaningConfig(), sourcePaths,
    });
  }

  labelPlaces(sourcePath: string) {
    return invoke<SpeakerLabelPlaces>("speaker_label_places_command", {
      corpusVersion: this.version, cleaningConfig: effectiveCleaningConfig(), sourcePath,
    });
  }

  writtenLabels(sourcePath: string, written: string) {
    return invoke<WrittenSpeakerLabels[]>("written_speaker_labels_command", {
      corpusVersion: this.version, cleaningConfig: effectiveCleaningConfig(), sourcePaths: this.paths, sourcePath, written,
    });
  }

  scan(minimumTexts: number) {
    return invoke<RepeatedPassageReport>("scan_repeated_passages_command", {
      ...this.request(), config: { minimumTexts, memoryCeilingBytes: 1_288_490_188 },
    });
  }

  effect(rule: PreparationRule) {
    return invoke<CleaningRuleEffect>("cleaning_rule_effect_command", { ...this.request(), rule });
  }

  /** Occurrences in the original texts: of each custom exclusion, and of the
   * known inline markup, in the order in which it can be replaced. */
  literalCounts() {
    return invoke<{ custom: number[]; markup: InlineMarkup[] }>("preparation_literal_counts_command", this.request());
  }
}
