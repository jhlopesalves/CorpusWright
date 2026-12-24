import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import type { ProjectSource } from "../../src/generated/ProjectSource";

const invoke = vi.fn();
vi.mock("../../src/features/prepare/ipc", () => ({ invoke, listen: vi.fn(async () => () => undefined) }));
vi.mock("../../src/app/system-ipc", () => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock("../../src/features/analyse/workbench", () => ({ refreshAnalyseWorkbench: vi.fn() }));

const pdf = (name: string, profile: ProjectSource["pdf_profile"]): ProjectSource => ({
  id: name, path: `/project/${name}`, file_name: name, extension: "pdf", kind: "pdf", status: "needs_ocr", reason_codes: [],
  extraction_route: "undecided", pdf_profile: profile, ocr_quality: null, added_at: "2026-12-24T00:00:00Z",
  last_checked_at: null, last_processed_at: null,
});

beforeEach(() => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].replace(/<script.*?<\/script>/gs, "");
  vi.resetModules();
  invoke.mockReset();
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
    if (command === "query_project_sources_command") return { items: sources, summary: { total_count: sources.length }, offset: 0 };
    return { summary: {}, corpusVersion: 2, recordCount: sources.length };
  });
  initCorpusHandlers();
  const done = openSourcePdfHandlingDialog("re-extract");
  return { done, sent: () => invoke.mock.calls.find(([command]) => command === "prepare_project_pdf_sources_command")?.[1] };
}
const dialogue = () => document.querySelector("#pdf-intake-modal")!;

it("extracts the selected PDFs with their stored handling", async () => {
  const { done, sent } = await extract([pdf("scan.pdf", "force_ocr"), pdf("plain.pdf", "standard")], async () => null);
  expect(dialogue().classList.contains("hidden")).toBe(false);
  expect(document.querySelector("#pdf-intake-stored-handling-list")!.textContent).toContain("Full OCR all pages: 1 PDF");
  await done;
  expect(sent()).toMatchObject({
    rootPath: "/project", paths: ["/project/scan.pdf", "/project/plain.pdf"], profileOverride: null, ocrQuality: "HighQuality",
  });
  expect(dialogue().classList.contains("hidden")).toBe(true);
  expect(document.querySelector("#status-bar")!.textContent)
    .toBe("Extracted text from 2 selected PDFs with mixed stored handling.");
});

it("cancels an extraction and restores the sources", async () => {
  let stop!: (reason: Error) => void;
  const { done, sent } = await extract([pdf("plain.pdf", "standard")], () => new Promise((_, reject) => { stop = reject; }));
  await vi.waitFor(() => expect(sent()).toMatchObject({ ocrQuality: "Balanced" }));
  const cancel = document.querySelector<HTMLButtonElement>("#cancel-pdf-intake-btn")!;
  expect(cancel.textContent).toBe("Cancel extraction");
  cancel.click();
  expect(invoke).toHaveBeenCalledWith("cancel_pdf_intake_materialization_command");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  stop(new Error("cancelled"));
  await done;
  expect(dialogue().classList.contains("hidden")).toBe(true);
  expect(document.querySelector("#status-bar")!.textContent).toBe("PDF text extraction cancelled. Sources restored.");
});
