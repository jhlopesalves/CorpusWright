/** The application in a browser: one recent project with known texts, answered as the core would. */
import { expect } from "@wdio/globals";
import type { ProjectSource } from "../../src/generated/ProjectSource.js";
import { corpusSize } from "../../src/features/analyse/corpus/format.js";
import { evidencePage, knownAnswers, twelveAnswers, type KnownAnswers } from "../known-corpus.js";
import { knownTexts, numbered, twelveTexts, type KnownText } from "../known-texts.js";
import { ANNOTATION, STEMS, STOPWORDS } from "../known-words.js";
import { plainCore, type PlainCore } from "../plain-core.js";

export const panes = {
  prepare: "#prepare-workbench",
  corpus: "#corpus-view",
  words: "#words-view",
  search: "#search-view",
  ngrams: "#ngrams-view",
  keyness: "#keyness-view",
};
export type View = keyof typeof panes;

export const view = (name: View) => $(`[data-view="${name}"]`);

export interface KnownCorpus {
  texts: KnownText[];
  answers: KnownAnswers;
}
export const eight: KnownCorpus = { texts: knownTexts, answers: knownAnswers };
export const twelve: KnownCorpus = { texts: twelveTexts, answers: twelveAnswers };

export const project = {
  name: "Garden texts",
  rootPath: "/tmp/corpuswright-browser/garden-texts",
  manifestPath: "/tmp/corpuswright-browser/garden-texts/corpuswright.json",
  projectVersion: 1,
  sourceRoots: [],
  language: "en",
  description: null,
};

/** Load the application afresh, with one recent project and the given text size. */
export async function startApplication(fontSize = 16): Promise<void> {
  await browser.tauri.restoreAllMocks();
  await browser.url("/?browser-workflow=1");
  await browser.execute((name, rootPath, size) => {
    localStorage.setItem("corpuswright.recentProjects.v1", JSON.stringify({
      version: 1,
      projects: [{ name, rootPath, lastOpenedAt: "2026-10-05T12:00:00Z" }],
    }));
    localStorage.setItem("corpuswright.appearance.v1", JSON.stringify({
      themeFamilyId: "wright", themeVariant: "light", fontSize: size,
    }));
  }, project.name, project.rootPath, fontSize);
  await browser.url("/?browser-workflow=1");
}

export async function openProject(name = project.name, { texts, answers }: KnownCorpus = eight): Promise<void> {
  const { overview } = answers;
  const sources: ProjectSource[] = texts.map(({ path }) => path).map((path, index) => ({
    id: `source-${index}`,
    path: `${project.rootPath}/${path}`,
    file_name: path.split("/")[1]!,
    extension: "txt",
    kind: "txt",
    status: "text_extracted",
    reason_codes: [],
    extraction_route: "plain_text",
    pdf_profile: null,
    ocr_quality: null,
    added_at: "2026-10-05T12:00:00Z",
    last_checked_at: null,
    last_processed_at: null,
  }));
  const count = sources.length;
  const summary = {
    total_count: count,
    loadable_count: count,
    extracted_text_count: count,
    processed_count: 0,
    warning_count: 0,
    status_counts: {
      unprocessed: 0, ready_to_process: 0, needs_ocr: 0, text_extracted: count,
      text_extracted_with_warnings: 0, processed: 0, processed_with_warnings: 0, failed: 0,
    },
    kind_counts: { pdf: 0, docx: 0, txt: count, html: 0, unknown: 0 },
  };
  const replies: Record<string, unknown> = {
    open_corpus_project_command: { ...project, name },
    read_prepare_settings_command: null,
    read_prepare_exclusions_command: { set: { version: 1, entries: [] }, digest: null, applied: [], speakerLabels: [], textsNotApplied: 0 },
    speaker_labels_command: [],
    speaker_label_places_command: { labels: [], places: [] },
    preparation_text_summaries_command: sources.map((source, index) => ({
      sourcePath: source.path, lines: 1, before: texts[index]!.words.length,
      after: texts[index]!.words.length, speakers: 0, spans: [],
    })),
    scan_repeated_passages_command: { texts: sources.map(source => source.path), passages: [], lines: [] },
    preparation_literal_counts_command: { custom: [1], markup: [] },
    save_prepare_settings_command: null,
    load_repeated_artifact_decisions_command: '{"version":1,"decisions":{}}',
    get_project_files_command: sources.map(source => ({ source, recognition: null })),
    project_file_extraction_count_command: 0,
    recognise_project_files_command: [],
    cancel_file_recognition_command: null,
    cancel_file_trial_command: null,
    query_project_sources_command: {
      total_count: count, offset: 0, limit: 200, items: sources, summary, inventory_summary: summary,
    },
    load_project_source_records_command: {
      summary: { total_files: count, total_bytes: 12_000 }, corpusVersion: 1, recordCount: count,
    },
    compute_word_count_window_command: {
      totalWords: overview.totalTokens, skippedOcrMode: false, processedCount: count, totalCount: count,
    },
    get_annotation_cache_availability_command: { state: "missing", detail: null },
    clear_corpus_command: null,
    query_vocabulary_map_command: answers.map,
    query_corpus_profile_command: answers.profile,
    query_document_groups_command: answers.groups,
    query_analysis_documents_command: {
      ...answers.documents,
      items: answers.documents.items.map((item) => ({ ...item, sourcePath: `${project.rootPath}/${item.relativePath}` })),
    },
  };
  for (const [command, reply] of Object.entries(replies)) {
    const mock = await browser.tauri.mock(command);
    await mock.mockResolvedValue(reply);
  }
  await answerPlainly(texts);
  const blocks = await browser.tauri.mock("preparation_blocks_command");
  await blocks.mockImplementation(pageFunction(`
    const name = args.sourcePath.split("/").at(-1);
    return [{ kind: "changed", start: 0, was: ["Source text of " + name], lines: ["Processed text of " + name] }];
  `));
  const effect = await browser.tauri.mock("cleaning_rule_effect_command");
  await effect.mockImplementation(pageFunction(`return { rule: args.rule, removed: 0, changed: 1, texts: 1, example: ${JSON.stringify(sources[0].path)} };`));
  const preview = await browser.tauri.mock("query_selected_source_preview_viewport_command");
  await preview.mockImplementation(pageFunction(`
    const chosen = ${JSON.stringify(sources)}.filter(({ id }) => args.selection.ids.includes(id));
    return {
      total_selected: chosen.length, viewport_start: 0, viewport_size: chosen.length,
      items: chosen.map((source) => ({
        source, preview_error: null,
        preview: {
          source_path: source.path, relative_path: source.file_name, document_type: "Text",
          text: (args.processed ? "Processed text of " : "Source text of ") + source.file_name,
          truncated: false, warnings: [],
        },
      })),
    };`));
  await $(".recent-project-open").click();
  await expect(view("prepare")).toBeEnabled();
  await expect($("#preparation h1")).toHaveText(name);
  await expect($("#preparation [data-field=filter]")).toBeDisplayed();
}

const QUESTIONS: Array<keyof PlainCore> = [
  "query_frequency_list_command", "query_group_frequencies_command", "query_annotated_frequency_command",
  "query_annotated_group_frequencies_command", "query_term_forms_command", "query_term_top_documents_command",
  "search_concordance_command", "query_concordance_profile_command", "query_concordance_collocations_command",
  "expand_concordance_context_command",
];

/** Answer the questions of Words and Search with the plain core, with or without an annotation. */
export async function answerPlainly(texts: KnownText[], annotated = true): Promise<void> {
  const options = { stems: STEMS, stopwords: STOPWORDS, annotation: annotated ? ANNOTATION : undefined };
  for (const command of QUESTIONS) {
    const mock = await browser.tauri.mock(command);
    await mock.mockImplementation(pageFunction(
      `return (${plainCore.toString()})(${JSON.stringify(numbered(texts))}, ${JSON.stringify(options)}).${command}(args);`,
    ));
  }
}

/** Build the analysis. The build is up to date when it carries the signature it was asked for. */
export async function buildAnalysis(upToDate = true, { answers }: KnownCorpus = eight): Promise<void> {
  const build = await browser.tauri.mock("build_analysis_corpus_command");
  const signature = upToDate ? "args.request.buildSignature" : '"an earlier build"';
  await build.mockImplementation(pageFunction(
    `return { ...${JSON.stringify(answers.overview)}, buildSignature: ${signature} };`,
  ));
  const lengths = await browser.tauri.mock("query_overview_distribution_command");
  await lengths.mockResolvedValue(answers.lengths);
  const { byLength, byMattr } = answers;
  const evidence = await browser.tauri.mock("query_overview_distribution_evidence_command");
  await evidence.mockImplementation(pageFunction(
    `return (${evidencePage.toString()})(${JSON.stringify({ byLength, byMattr })}, args.query);`,
  ));
  await view("corpus").click();
  await $(panes.corpus).$("button=Build analysis").click();
  await expect($(".corpus-totals")).toHaveText(corpusSize(answers.overview));
}

/** The body of a function that answers a command inside the page. */
export function pageFunction(body: string): (...args: unknown[]) => unknown {
  return new Function("args", body) as (...args: unknown[]) => unknown;
}
