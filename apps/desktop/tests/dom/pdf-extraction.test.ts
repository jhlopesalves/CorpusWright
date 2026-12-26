import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import type { ProjectSource } from "../../src/generated/ProjectSource";

const invoke = vi.fn();
const listeners = new Map<string, (event: { payload: unknown }) => void>();
vi.mock("../../src/features/prepare/ipc", () => ({
  invoke, listen: vi.fn(async (name: string, callback: (event: { payload: unknown }) => void) => {
    listeners.set(name, callback);
    return () => listeners.delete(name);
  }),
}));
vi.mock("../../src/app/system-ipc", () => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock("../../src/features/analyse/workbench", () => ({ refreshAnalyseWorkbench: vi.fn() }));

const pdf = (name: string, profile: ProjectSource["pdf_profile"], route: ProjectSource["extraction_route"] = "undecided"): ProjectSource => ({
  id: name, path: `/project/${name}`, file_name: name, extension: "pdf", kind: "pdf",
  status: route === "ocr_required" ? "needs_ocr" : "ready_to_process", reason_codes: [],
  extraction_route: route, pdf_profile: profile, ocr_quality: null, added_at: "2026-12-24T00:00:00Z",
  last_checked_at: null, last_processed_at: null,
});
const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const button = (selector: string) => el<HTMLButtonElement>(selector);
const emit = (name: string, payload: unknown) => listeners.get(name)?.({ payload });
beforeEach(() => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].replace(/<script.*?<\/script>/gs, "");
  vi.resetModules();
  invoke.mockReset();
  listeners.clear();
});

async function extract(sources: ProjectSource[], prepare: () => Promise<unknown>) {
  const { state } = await import("../../src/app/state");
  const { rememberSelectedProjectSource } = await import("../../src/features/prepare/sources");
  const { initCorpusHandlers, openSourcePdfHandlingDialog } = await import("../../src/features/prepare/corpus/controller");
  state.activeProject = { name: "Project", rootPath: "/project" } as typeof state.activeProject;
  state.projectSources = sources;
  sources.forEach(rememberSelectedProjectSource);
  invoke.mockImplementation(async (command: string) => {
    if (command === "audit_pdf_files_command") return [];
    if (command === "prepare_project_pdf_sources_command") return prepare();
    if (command === "query_project_sources_command") return {
      items: sources, inventory_summary: { total_count: sources.length, loadable_count: sources.length }, offset: 0,
    };
    return { summary: { root: "/project" }, corpusVersion: 2, recordCount: sources.length };
  });
  initCorpusHandlers();
  const done = openSourcePdfHandlingDialog("re-extract");
  await vi.waitFor(() => expect(el<HTMLDialogElement>("#source-import-modal").open).toBe(true));
  return { done, sent: () => invoke.mock.calls.find(([command]) => command === "prepare_project_pdf_sources_command")?.[1] };
}

it("saves each stored method and starts extraction outside the dialogue", async () => {
  let finish!: () => void;
  const sources = [pdf("scan.pdf", "force_ocr", "ocr_required"), pdf("plain.pdf", "standard", "embedded_text")];
  const { done, sent } = await extract(sources, () => new Promise<void>(resolve => { finish = resolve; }));
  expect(el("#source-import-title").textContent).toBe("PDF handling");
  expect(el('[data-method="group-ocr_required"]').textContent).toContain("OCR, stored");
  expect(document.querySelector("[data-quality]")).toBeNull();
  button("#confirm-source-import-extract-btn").click();
  await vi.waitFor(() => expect(sent()).toMatchObject({
    rootPath: "/project", paths: ["/project/scan.pdf", "/project/plain.pdf"], profileOverride: null, ocrQuality: "Balanced",
  }));
  expect(el<HTMLDialogElement>("#source-import-modal").open).toBe(false);
  expect(el("#prep-extraction").hidden).toBe(false);
  expect(invoke.mock.calls.some(([command]) => command === "update_project_source_pdf_handling_command")).toBe(false);
  const count = invoke.mock.calls.filter(([command]) => command === "query_project_sources_command").length;
  emit("pdf-intake-source-ready", { rootPath: "/project", sourcePath: "/project/scan.pdf", failed: false, warnings: 1 });
  await vi.waitFor(() => expect(invoke.mock.calls.filter(([command]) => command === "query_project_sources_command").length).toBeGreaterThan(count));
  expect(el("#prep-extraction").hidden).toBe(false);
  emit("pdf-intake-source-ready", { rootPath: "/project", sourcePath: "/project/plain.pdf", failed: false, warnings: 0 });
  finish();
  await done;
  expect(el("#status-bar").textContent).toBe("Text extracted from 2 files. 1 with warnings.");
  button("#prep-extraction button").click();
  expect(el("#prep-extraction").hidden).toBe(true);
});

it("cancels the active job but keeps previously published files", async () => {
  let stop!: (reason: Error) => void;
  const { done, sent } = await extract([pdf("plain.pdf", "standard"), pdf("scan.pdf", "force_ocr")],
    () => new Promise((_, reject) => { stop = reject; }));
  button("#confirm-source-import-extract-btn").click();
  await vi.waitFor(() => expect(sent()).toBeDefined());
  emit("pdf-intake-source-ready", { rootPath: "/project", sourcePath: "/project/plain.pdf", failed: false, warnings: 0 });
  button("#prep-extraction button").click();
  expect(invoke).toHaveBeenCalledWith("cancel_pdf_intake_materialization_command");
  stop(new Error("PDF intake cancelled"));
  await done;
  expect(el("#status-bar").textContent).toBe("Extraction cancelled. 1 of 2 files extracted.");
});

it("does not start an extraction when the dialogue is cancelled", async () => {
  const { done, sent } = await extract([pdf("scan.pdf", "force_ocr")], async () => undefined);
  button("#cancel-source-import-btn").click();
  await done;
  expect(sent()).toBeUndefined();
  expect(invoke.mock.calls.some(([name]) => name === "update_project_source_pdf_handling_command")).toBe(false);
});

it("saves only changed handling without starting an extraction", async () => {
  const { done, sent } = await extract([pdf("plain.pdf", "standard", "embedded_text")], async () => undefined);
  const select = el<HTMLSelectElement>('[data-method="group-embedded_text"]');
  select.value = "by_page_origin";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  button("#confirm-source-import-btn").click();
  await done;
  expect(invoke).toHaveBeenCalledWith("update_project_source_pdf_handling_command", {
    rootPath: "/project",
    overrides: [{ path: "/project/plain.pdf", pdfProfile: "by_page_origin", ocrQuality: "Balanced" }],
  });
  expect(sent()).toBeUndefined();
});

it("reports a failing file without discarding completed files", async () => {
  let stop!: (reason: Error) => void;
  const { done, sent } = await extract([pdf("plain.pdf", "standard"), pdf("broken.pdf", "standard")],
    () => new Promise((_, reject) => { stop = reject; }));
  button("#confirm-source-import-extract-btn").click();
  await vi.waitFor(() => expect(sent()).toBeDefined());
  emit("pdf-intake-source-ready", { rootPath: "/project", sourcePath: "/project/plain.pdf", failed: false, warnings: 0 });
  emit("pdf-intake-source-ready", { rootPath: "/project", sourcePath: "/project/broken.pdf", failed: true, warnings: 1 });
  stop(new Error("PDF materialisation failed"));
  await done;
  expect(el("#status-bar").textContent).toContain("Extraction stopped. 1 of 2 files extracted.");
});

it("groups 500 PDFs, changes a group and a file, restores stored methods, and skips a text-only selection", async () => {
  const { showPdfDialogue } = await import("../../src/features/prepare/corpus/pdf-dialog");
  const sources = Array.from({ length: 500 }, (_, index) =>
    pdf(`text-${index}.pdf`, index < 250 ? "standard" : "force_ocr", index < 250 ? "embedded_text" : "ocr_required"));
  const done = showPdfDialogue({ candidates: sources, duplicate_count: 2, ignored_count: 1 });
  expect(el("#source-import-modal .pdf-lead").textContent).toBe("500 selected files.");
  expect(document.querySelectorAll(".pdf-file-row")).toHaveLength(2);
  const change = (selector: string, value: string) => {
    const select = el<HTMLSelectElement>(selector); select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };
  change('[data-method="group-ocr_required"]', "standard");
  expect(document.querySelector("#pdf-warning")).toBeNull();
  button('[data-group="embedded_text"]').click();
  expect(document.querySelectorAll(".pdf-one")).toHaveLength(250);
  change('[data-method="file-0"]', "force_ocr");
  expect(document.querySelector("#pdf-warning")).not.toBeNull();
  expect(el('[data-method="group-embedded_text"]').textContent).toContain("Different for each file");
  button("#source-import-reset-pdf-handling").click();
  expect(button("#source-import-reset-pdf-handling").hidden).toBe(true);
  button("#confirm-source-import-btn").click();
  const result = await done;
  expect(result?.pdfHandlingOverrides).toHaveLength(0);
  expect(result?.extractTextNow).toBe(false);
  const textOnly = { ...pdf("text.txt", null), kind: "txt" as const };
  expect(await showPdfDialogue({ candidates: [textOnly], duplicate_count: 0, ignored_count: 0 }))
    .toEqual({ pdfHandlingOverrides: [], extractTextNow: false });
  expect(el<HTMLDialogElement>("#source-import-modal").open).toBe(false);
});

it("warns about spelling changes only while a file uses OCR", async () => {
  const { showPdfDialogue } = await import("../../src/features/prepare/corpus/pdf-dialog");
  const done = showPdfDialogue({ candidates: [pdf("scan.pdf", "force_ocr", "ocr_required")], duplicate_count: 0, ignored_count: 0 });
  expect(document.querySelector("#pdf-warning")).not.toBeNull();
  expect(document.querySelector("#pdf-warning")?.textContent).toBe("OCR may replace an old or unusual spelling with a modern one.");
  expect(button("#confirm-source-import-extract-btn").getAttribute("aria-describedby")).toBe("pdf-warning");
  const select = el<HTMLSelectElement>('[data-method="group-ocr_required"]');
  select.value = "standard";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  expect(document.querySelector("#pdf-warning")).toBeNull();
  button("#cancel-source-import-btn").click();
  await done;
});

it("offers the order by layout only to the files that already have it", async () => {
  const { showPdfDialogue } = await import("../../src/features/prepare/corpus/pdf-dialog");
  const done = showPdfDialogue({ candidates: [pdf("old.pdf", "layout_heavy", "embedded_text"), pdf("scan.pdf", "force_ocr", "ocr_required")],
    duplicate_count: 0, ignored_count: 0 });
  const offered = (selector: string) => [...el<HTMLSelectElement>(selector).options].map(option => option.value);
  expect(offered('[data-method="group-embedded_text"]')).toContain("layout_heavy");
  expect(offered('[data-method="group-ocr_required"]')).not.toContain("layout_heavy");
  button("#cancel-source-import-btn").click();
  await done;
});

it("keeps a stored legacy OCR quality unchanged unless its method is changed", async () => {
  const { showPdfDialogue } = await import("../../src/features/prepare/corpus/pdf-dialog");
  const source = { ...pdf("legacy.pdf", "force_ocr", "ocr_required"), ocr_quality: "HighQuality" as const };
  const review = { candidates: [source], duplicate_count: 0, ignored_count: 0 };
  const done = showPdfDialogue(review);
  expect(document.querySelector("[data-quality]")).toBeNull();
  button("#confirm-source-import-btn").click();
  expect(await done).toEqual({ pdfHandlingOverrides: [], extractTextNow: false });

});

it("registers PDF input and opens Files without the former import dialogue", async () => {
  const { state } = await import("../../src/app/state");
  const { registerFilesForActiveProject } = await import("../../src/features/prepare/corpus/controller");
  state.activeProject = { name: "Project", rootPath: "/project" } as typeof state.activeProject;
  let opened = 0;
  const onOpen = () => opened++;
  window.addEventListener("corpuswright:files-open", onOpen);
  invoke.mockImplementation(async (command: string) => {
    if (command === "fast_import_project_source_files_command")
      return { imported: true, requiresPdfHandling: true, addedCount: 1, duplicateCount: 1, ignoredCount: 1 };
    if (command === "query_project_sources_command")
      return { items: [], total_count: 0, inventory_summary: { total_count: 0, loadable_count: 0 } };
    return {};
  });
  try {
    await registerFilesForActiveProject(["/project/new.pdf"]);
    expect(opened).toBe(1);
    expect(el<HTMLDialogElement>("#source-import-modal").open).toBe(false);
    expect(invoke.mock.calls.some(([command]) => command === "prepare_project_pdf_sources_command")).toBe(false);
    expect(invoke.mock.calls.some(([command]) => command.includes("review_project_source"))).toBe(false);
  } finally { window.removeEventListener("corpuswright:files-open", onOpen); }
});
