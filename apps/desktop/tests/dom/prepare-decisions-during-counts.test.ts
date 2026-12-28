/** The desktop screen: a decision made while the texts are counted after a change of rule. */
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { state, type ActiveProject } from "../../src/app/state";
import type { PreparationExclusions } from "../../src/generated/PreparationExclusions";
import type { ProjectSource } from "../../src/generated/ProjectSource";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { invoke } from "../../src/features/prepare/ipc";
import { initPreparation } from "../../src/features/prepare/screen/controller";

vi.mock("../../src/features/prepare/ipc", () => ({ invoke: vi.fn(), listen: vi.fn(async () => () => undefined) }));
vi.mock("../../src/features/analyse/workbench/build", () => ({ analysisStatus: () => "not-built", handleBuildAnalysisCorpus: vi.fn() }));
vi.mock("../../src/features/prepare/cleaning/finder-decisions", () => ({ syncDecisionsWithActiveRules: vi.fn(async () => undefined) }));
vi.mock("../../src/features/prepare/corpus/controller", () => ({
  loadCorpusFromProjectSources: vi.fn(), openDirectoryFromPicker: vi.fn(), openFilesFromPicker: vi.fn(), openSourcePdfHandlingDialog: vi.fn(),
}));
vi.mock("../../src/app/system-ipc", () => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn() }));

const paths = [0, 1, 2].map(i => `/project/text${i}.txt`);
const sources = paths.map((path, i): ProjectSource => ({
  id: String(i), path, file_name: `text${i}.txt`, extension: "txt", kind: "txt", status: "text_extracted",
  reason_codes: [], extraction_route: "plain_text", pdf_profile: null, ocr_quality: null,
  added_at: "2026-12-28T00:00:00Z", last_checked_at: null, last_processed_at: null,
}));

it("stores the exclusions and the speaker labels that are chosen while the texts are counted", async () => {
  const reference = new DOMParser().parseFromString(readFileSync("index.html", "utf8").replace(/<head>[\s\S]*?<\/head>/i, ""), "text/html");
  document.body.replaceChildren(reference.querySelector("#prepare-workbench")!);
  state.activeProject = { name: "Fixture", rootPath: "/project" } as ActiveProject;
  state.currentCorpusVersion = 1;
  state.activeView = "prepare";
  state.activeCleaningConfig = createDefaultCleaningConfig();

  let stored: PreparationExclusions[] = [];
  let digest: string | null = null;
  let sequence = 0;
  const ann = { label: { form: "colon", name: "Ann" }, count: 2, tokens: 2 };
  let chosen: typeof ann[] = [];
  /** The counts that have been asked for and are still running. */
  const counts: Array<() => void> = [];
  let holding = false;
  let finishSave: (() => void) | null = null;
  const report = () => ({ set: { version: 1, entries: [] }, digest, applied: stored, speakerLabels: [], textsNotApplied: 0 });
  const calls = (name: string) => vi.mocked(invoke).mock.calls.filter(([command]) => command === name);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case "query_project_sources_command": return { items: sources, total_count: sources.length };
      case "read_prepare_exclusions_command": return report();
      case "scan_repeated_passages_command": return { texts: paths, passages: [], lines: [{
        kind: "notice", reason: "legal_vocabulary", place: "start", words: 6, line: "Copyright notice", forms: 1,
        occurrences: 3, texts: 3, places: paths.map((_, text) => ({ text, start: 0, end: 0 })),
      }] };
      case "preparation_text_summaries_command": {
        const asked = digest;
        if (holding) await new Promise<void>(resolve => counts.push(resolve));
        // The core refuses a count for decisions that have been replaced.
        if (asked !== digest) throw new Error("Preparation exclusions have changed");
        return (args!.sourcePaths as string[]).map(sourcePath => {
          const spans = stored.find(item => item.sourcePath === sourcePath)?.ranges ?? [];
          return { sourcePath, lines: 2, before: 5, after: spans.length ? 3 : 5, speakers: 0, spans };
        });
      }
      case "preparation_blocks_command":
        return [{ kind: "kept", start: 0, lines: ["Copyright notice", "One two three"], was: [] }];
      case "replace_prepare_exclusions_command":
        stored = args!.exclusions as PreparationExclusions[];
        digest = String(++sequence);
        return report();
      case "replace_speaker_labels_command":
        chosen = [ann];
        digest = String(++sequence);
        return report();
      case "cleaning_rule_effect_command": return { rule: args!.rule, removed: 0, changed: 1, texts: 3, example: paths[0] };
      case "save_prepare_settings_command": return new Promise<null>(resolve => { finishSave = () => resolve(null); });
      case "speaker_labels_command": return (args!.sourcePaths as string[]).map(sourcePath =>
        ({ sourcePath, speakers: true, found: [ann], chosen, notApplied: false }));
      case "speaker_label_places_command": return { labels: [], places: [] };
      case "preparation_literal_counts_command": return { custom: [], markup: [] };
      default: throw new Error(`Unmocked command ${command}`);
    }
  });
  initPreparation();
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
  const root = document.querySelector("#preparation")!;
  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const build = () => find<HTMLButtonElement>('[data-action="build"]');
  await vi.waitFor(() => expect(find(".prep-top p").textContent).toContain("15 tokens. No exclusions."));

  // A rule is changed, and its counts begin once it is written.
  holding = true;
  find("#prep-tab-cleaning").click();
  find('[data-field="rule:lowercase"]').click();
  await vi.waitFor(() => expect(finishSave).not.toBeNull());
  expect(counts).toHaveLength(0);
  finishSave!();
  await vi.waitFor(() => expect(counts).toHaveLength(1));

  find("#prep-tab-repeated").click();
  find('[data-field="line:0"]').click();
  await vi.waitFor(() => expect(calls("replace_prepare_exclusions_command")).toHaveLength(1));
  const change = calls("replace_prepare_exclusions_command")[0][1] as { cleaningConfig: { lowercase: boolean } };
  expect(change.cleaningConfig.lowercase).toBe(true);
  expect(find<HTMLInputElement>('[data-field="line:0"]').checked).toBe(true);
  // The analysis still waits for the counts.
  expect(build().disabled).toBe(true);

  // The count for the decisions before it fails unseen, and the next one has the exclusion.
  await vi.waitFor(() => expect(counts).toHaveLength(2));
  for (const finish of counts.splice(0)) finish();
  await vi.waitFor(() => expect(find(".prep-top p").textContent).toContain("9 tokens. 6 excluded."));
  await vi.waitFor(() => expect(build().disabled).toBe(false));

  // The same holds for the speaker labels.
  finishSave = null;
  find("#prep-tab-cleaning").click();
  find('[data-field="rule:normalize_unicode"]').click();
  await vi.waitFor(() => expect(finishSave).not.toBeNull());
  finishSave!();
  await vi.waitFor(() => expect(counts).toHaveLength(1));
  find("#prep-tab-speakers").click();
  find('[data-action="speakers"]').click();
  await vi.waitFor(() => expect(calls("replace_speaker_labels_command")).toHaveLength(1));
  await vi.waitFor(() => expect(counts).toHaveLength(2));
  for (const finish of counts) finish();
  await vi.waitFor(() => expect(build().disabled).toBe(false));
  expect(find('[role="alert"]').textContent).toBe("");
  state.activeProject = null;
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
});
