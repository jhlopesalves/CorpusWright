/** The text of a PDF file that is asked for in Prepare while the settings are stored or the texts counted. */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActiveProject } from "../../src/app/state";
import type { CleaningConfig } from "../../src/generated/CleaningConfig";
import type { ProjectSource } from "../../src/generated/ProjectSource";

const invoke = vi.fn();
vi.mock("../../src/features/prepare/ipc", () => ({ invoke, listen: vi.fn(async () => () => undefined) }));
vi.mock("../../src/app/system-ipc", () => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock("../../src/features/analyse/workbench", () => ({ refreshAnalyseWorkbench: vi.fn() }));
vi.mock("../../src/features/analyse/workbench/build", () => ({ analysisStatus: () => "not-built", handleBuildAnalysisCorpus: vi.fn() }));
vi.mock("../../src/features/prepare/cleaning/finder-decisions", () => ({ syncDecisionsWithActiveRules: vi.fn(async () => undefined) }));

const source = (name: string, status: ProjectSource["status"], route: ProjectSource["extraction_route"]): ProjectSource => ({
  id: name, path: `/project/${name}`, file_name: name, extension: name.split(".")[1], kind: name.endsWith("pdf") ? "pdf" : "txt",
  status, reason_codes: [], extraction_route: route, pdf_profile: null, ocr_quality: null,
  added_at: "2026-12-28T00:00:00Z", last_checked_at: null, last_processed_at: null,
});

const held = new Set<string>();
const waiting: Array<() => void> = [];
const letGo = () => { held.clear(); waiting.splice(0).forEach(go => go()); };
const pause = () => new Promise(resolve => setTimeout(resolve, 20));
const extractions = () => invoke.mock.calls.filter(([command]) => command === "prepare_project_pdf_sources_command").map(([, args]) => args);

async function open() {
  vi.resetModules();
  invoke.mockReset();
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].replace(/<script.*?<\/script>/gs, "");
  const sources = [source("one.txt", "text_extracted", "plain_text"), source("scan.pdf", "needs_ocr", "ocr_required"),
    source("plain.pdf", "ready_to_process", "embedded_text")];
  const report = { set: { version: 1, entries: [] }, digest: null, applied: [], speakerLabels: [], textsNotApplied: 0 };
  let version = 1;
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (held.has(command)) await new Promise<void>(resolve => waiting.push(resolve));
    switch (command) {
      case "query_project_sources_command": return { items: sources, total_count: sources.length,
        inventory_summary: { total_count: sources.length, loadable_count: sources.length }, offset: 0 };
      case "load_project_source_records_command": return { summary: { root: "/project" }, corpusVersion: ++version, recordCount: sources.length };
      case "prepare_project_pdf_sources_command":
        for (const item of sources) if ((args.paths as string[]).includes(item.path)) item.status = "text_extracted";
        return null;
      case "read_prepare_exclusions_command": return report;
      case "scan_repeated_passages_command": return { texts: [], passages: [], lines: [] };
      case "preparation_text_summaries_command": return (args.sourcePaths as string[]).map(sourcePath =>
        ({ sourcePath, lines: 1, before: 5, after: 5, speakers: 0, spans: [] }));
      case "preparation_blocks_command": return [{ kind: "kept", start: 0, lines: ["One two three four five"], was: [] }];
      case "cleaning_rule_effect_command": return { rule: args.rule, removed: 0, changed: 1, texts: 1, example: null };
      case "speaker_labels_command": return [];
      case "speaker_label_places_command": return { labels: [], places: [] };
      case "preparation_literal_counts_command": return { custom: [], markup: [] };
      case "save_prepare_settings_command": return null;
      default: throw new Error(`Unmocked command ${command}`);
    }
  });
  const { state } = await import("../../src/app/state");
  const { createDefaultCleaningConfig } = await import("../../src/features/prepare/cleaning/config");
  const { initPreparation } = await import("../../src/features/prepare/screen/controller");
  const { initCorpusHandlers } = await import("../../src/features/prepare/corpus/controller");
  state.activeProject = { name: "Fixture", rootPath: "/project" } as ActiveProject;
  state.currentCorpusVersion = version;
  state.activeView = "prepare";
  state.activeCleaningConfig = createDefaultCleaningConfig();
  initPreparation();
  initCorpusHandlers();
  close = () => { state.activeProject = null; window.dispatchEvent(new Event("corpuswright:prepare-loaded")); };
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
  const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>("#preparation " + selector)!;
  const tokens = (count: number) => vi.waitFor(() => {
    expect(find(".prep-top p").textContent).toContain(`${count} tokens.`);
    expect(find(".prep-top small").textContent).not.toMatch(/Updating|Scanning|Extracting/);
  });
  await tokens(5);
  return { find, tokens };
}
let close = () => {};

afterEach(() => { letGo(); close(); });

describe.each([
  ["scan.pdf", "text:1", "Run OCR", "force_ocr"],
  ["plain.pdf", "text:2", "Extract text", null],
])("%s", (name, item, label, profileOverride) => {
  it.each([
    ["the settings are stored", "save_prepare_settings_command"],
    ["the texts are counted", "preparation_text_summaries_command"],
    ["nothing else runs", ""],
  ])("is extracted when it is asked for while %s", async (_, command) => {
    const { find, tokens } = await open();
    find(`[data-action="${item}"]`).click();
    await vi.waitFor(() => expect(find('[data-action="ocr"]').textContent).toBe(label));
    find("#prep-tab-cleaning").click();
    if (command) held.add(command);
    find('[data-field="rule:lowercase"]').click();
    if (command) await vi.waitFor(() => expect(waiting).toHaveLength(1));
    await pause();

    find('[data-action="ocr"]').click();
    // The settings before it must be stored, and the counts may go on.
    if (command.startsWith("save")) { await pause(); expect(extractions()).toEqual([]); letGo(); }
    await vi.waitFor(() => expect(extractions()).toHaveLength(1));
    expect(extractions()[0]).toMatchObject({ paths: [`/project/${name}`], profileOverride });
    expect((extractions()[0].cleaningConfig as CleaningConfig).lowercase).toBe(true);
    letGo();
    await tokens(10);
    expect(document.querySelector("#status-bar")!.textContent).toBe("Text extracted from 1 file.");
    expect(find('[role="alert"]').textContent).toBe("");
  });
});
