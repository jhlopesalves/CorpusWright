/**
 * While files are chosen, inspected, imported or checked, a second request of that kind has no
 * answer: its control is disabled, and it can be used again afterwards.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectSource } from "../../src/generated/ProjectSource";

const open = vi.fn();
const invoke = vi.fn();
const listen = vi.fn(async () => () => undefined);
vi.mock("../../src/app/system-ipc", () => ({ invoke, open, save: vi.fn(), listen, projectHost: null }));
vi.mock("../../src/features/analyse/workbench", () => ({ refreshAnalyseWorkbench: vi.fn(), resetWorkbench: vi.fn() }));
vi.mock("../../src/features/analyse/workbench/build", () => ({ analysisStatus: () => "not-built", handleBuildAnalysisCorpus: vi.fn() }));

const find = <T extends HTMLElement = HTMLButtonElement>(selector: string) => document.querySelector<T>(selector)!;
/** A promise that the test lets go. */
function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>(resolve => { release = resolve; });
  return { promise, release };
}
const intake = (files: string[]) => ({ files, folders: [], skipped: 0 });

// The test environment has no constructor of options.
vi.stubGlobal("Option", function (text: string, value: string) {
  const option = document.createElement("option");
  option.textContent = text;
  option.value = value;
  return option;
});

beforeEach(() => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].replace(/<script.*?<\/script>/gs, "");
  vi.resetModules();
  invoke.mockReset();
  open.mockReset();
  localStorage.clear();
});

describe("the start screen", () => {
  const sources = ["#project-create-add-files", "#project-create-add-folder"];
  const menu = ["#menu-new-project", "#menu-open-project", "#menu-open-folder-project", "#btn-open-project"];
  const disabled = (selectors: string[]) => selectors.map(selector => find(selector).disabled);

  it("disables the choice of files while files are chosen and inspected", async () => {
    const chosen = held<string[]>();
    const inspected = held<unknown>();
    open.mockReturnValue(chosen.promise);
    invoke.mockReturnValue(inspected.promise);
    const { initProjectEntry } = await import("../../src/features/project/controller");
    initProjectEntry();
    find(sources[0]).focus();
    find(sources[0]).click();
    expect(disabled([...sources, ...menu])).toEqual([true, true, true, true, true, true]);
    chosen.release(["/home/a.txt"]);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("inspect_project_intake_command", { paths: ["/home/a.txt"] }));
    expect(disabled(sources)).toEqual([true, true]);
    inspected.release(intake(["/home/a.txt"]));
    await vi.waitFor(() => expect(disabled([...sources, ...menu])).toEqual([false, false, false, false, false, false]));
    expect(document.activeElement).toBe(find(sources[0]));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("enables it again when the inspection fails", async () => {
    open.mockResolvedValue(["/home/a.txt"]);
    invoke.mockRejectedValue(new Error("The folder is gone."));
    const { initProjectEntry } = await import("../../src/features/project/controller");
    initProjectEntry();
    find(sources[1]).click();
    await vi.waitFor(() => expect(find<HTMLElement>("#welcome-status").textContent).toBe("The folder is gone."));
    await vi.waitFor(() => expect(disabled([...sources, ...menu])).toEqual([false, false, false, false, false, false]));
  });

  it("joins the files dropped during a choice to the chosen ones", async () => {
    const chosen = held<string[]>();
    open.mockReturnValue(chosen.promise);
    invoke.mockImplementation(async (_command: string, { paths }: { paths: string[] }) => intake(paths));
    const { initProjectEntry } = await import("../../src/features/project/controller");
    initProjectEntry();
    const dropped = (listen.mock.calls as unknown as Array<[string, (event: { payload: unknown }) => void]>)
      .filter(([name]) => name === "tauri://drag-drop").at(-1)![1];
    find(sources[0]).click();
    dropped({ payload: { paths: ["/home/dropped.txt"] } });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    chosen.release(["/home/chosen.txt"]);
    await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith("inspect_project_intake_command",
      { paths: ["/home/dropped.txt", "/home/chosen.txt"] }));
  });
});

describe("Prepare", () => {
  const source: ProjectSource = {
    id: "a", path: "/project/a.pdf", file_name: "a.pdf", extension: "pdf", kind: "pdf", status: "text_extracted",
    reason_codes: [], extraction_route: "embedded_text", pdf_profile: "standard", ocr_quality: null,
    added_at: "2026-12-28T00:00:00Z", last_checked_at: null, last_processed_at: null,
  };

  async function prepare() {
    const waiting = new Map<string, Promise<unknown>>();
    invoke.mockImplementation(async (command: string, args: { sourcePaths?: string[] }) => {
      if (waiting.has(command)) await waiting.get(command);
      switch (command) {
        case "query_project_sources_command": return { items: [source], total_count: 1, inventory_summary: { total_count: 1, loadable_count: 1 } };
        case "read_prepare_exclusions_command": return { set: { version: 1, entries: [] }, digest: null, applied: [], speakerLabels: [], textsNotApplied: 0 };
        case "scan_repeated_passages_command": return { texts: [source.path], passages: [], lines: [] };
        case "preparation_text_summaries_command": return args.sourcePaths!.map(sourcePath => ({ sourcePath, lines: 1, before: 2, after: 2, speakers: 0, spans: [] }));
        case "preparation_blocks_command": return [{ kind: "kept", start: 0, lines: ["Two words"], was: [] }];
        case "speaker_labels_command": return [];
        case "speaker_label_places_command": return { labels: [], places: [] };
        case "fast_import_project_source_files_command": return { imported: true, requiresPdfHandling: false, addedCount: 0, duplicateCount: 1, ignoredCount: 0 };
        case "audit_pdf_files_command": throw new Error("The file is gone.");
        case "load_project_source_records_command": return { summary: { root: "/project" }, corpusVersion: 1, recordCount: 1 };
        default: throw new Error(`Unmocked command ${command}`);
      }
    });
    const { state } = await import("../../src/app/state");
    const { initPreparation } = await import("../../src/features/prepare/screen/controller");
    const article = find<HTMLElement>("#preparation article");
    Object.defineProperty(article, "clientHeight", { value: 600 });
    Object.defineProperty(article, "clientWidth", { value: 640 });
    initPreparation();
    state.activeProject = { name: "Fixture", rootPath: "/project" } as typeof state.activeProject;
    state.currentCorpusVersion = 1;
    state.activeView = "prepare";
    window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
    await vi.waitFor(() => expect(find<HTMLElement>(".prep-top p").textContent).toContain("2 tokens."));
    return waiting;
  }

  it("disables the choice of files while files are chosen and imported", async () => {
    const waiting = await prepare();
    const chosen = held<string[]>();
    const imported = held<void>();
    open.mockReturnValue(chosen.promise);
    waiting.set("fast_import_project_source_files_command", imported.promise);
    find('[data-action="add"]').click();
    find('[data-action="files"]').click();
    find('[data-action="add"]').click();
    const both = () => ['[data-action="files"]', '[data-action="folder"]'].map(selector => find(selector).disabled);
    expect(both()).toEqual([true, true]);
    chosen.release(["/home/b.txt"]);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("fast_import_project_source_files_command", expect.anything()));
    expect(both()).toEqual([true, true]);
    imported.release();
    // The project is read again with its new files, and the choice is folded.
    await vi.waitFor(() => expect(find('[data-action="files"]')).toBeNull());
    find('[data-action="add"]').click();
    expect(both()).toEqual([false, false]);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("disables what is done with the selected PDF files while they are checked", async () => {
    const waiting = await prepare();
    const checked = held<void>();
    waiting.set("audit_pdf_files_command", checked.promise);
    find<HTMLInputElement>('[data-field="tick:0"]').click();
    const both = () => ['[data-action="extract"]', '[data-action="handling"]'].map(selector => find(selector).disabled);
    expect(both()).toEqual([false, false]);
    find('[data-action="handling"]').click();
    expect(both()).toEqual([true, true]);
    checked.release();
    await vi.waitFor(() => expect(both()).toEqual([false, false]));
    expect(invoke.mock.calls.filter(([command]) => command === "audit_pdf_files_command")).toHaveLength(1);
  });
});
