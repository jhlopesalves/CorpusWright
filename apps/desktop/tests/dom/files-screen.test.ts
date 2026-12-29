import { beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { FileBatchSource } from "../../src/generated/FileBatchSource";
import type { PdfKind } from "../../src/generated/PdfKind";
import { batches, currentProfile } from "../../src/features/prepare/screen/file-kinds";
import { FilesScreen } from "../../src/features/prepare/screen/files";
import { state, type ActiveProject } from "../../src/app/state";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { initExtraction } from "../../src/features/prepare/corpus/extraction";

const { invoke, listeners } = vi.hoisted(() => ({ invoke: vi.fn(), listeners: new Map<string, (event: { payload: unknown }) => void>() }));
vi.mock("../../src/features/prepare/ipc", () => ({
  invoke, listen: vi.fn(async (name: string, callback: (event: { payload: unknown }) => void) => {
    listeners.set(name, callback);
    return () => listeners.delete(name);
  }),
}));
const emit = (name: string, payload: unknown) => listeners.get(name)?.({ payload });
const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const fixture = (i: number, kind: PdfKind): FileBatchSource => ({
  source: { id: String(i), file_name: `file-${i}.pdf`, path: `/project/file-${i}.pdf`, extension: "pdf", kind: "pdf",
    status: "unprocessed", reason_codes: [], extraction_route: "undecided", pdf_profile: null, ocr_quality: null,
    added_at: "", last_checked_at: null, last_processed_at: null,
    file_intake: { awaiting_extraction: true, set_aside: false, accepted_profile: null, suspended_exclusion: null } },
  recognition: { rule_version: 1, digest: String(i), moved_to: null, measured: {
    kind, reason: kind === "not_certain" ? "too_few_letters" : null, sampled_letters: 500, unmapped_share: 0,
    column_pages: kind === "digital2" ? 1 : 0, pages_with_lines: 1, odd_page: null,
    scanned_pages: kind === "scan_none" ? 1 : 0, digital_pages: kind === "scan_none" ? 0 : 1, scanned_with_text: 0,
    pages: [{ characters: 500, image_cover: kind === "scan_none" ? .9 : 0, hidden_text: 0, origin: kind === "scan_none" ? "scanned" : "digital", detail: null }],
  }},
});
beforeEach(() => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].replace(/<script.*?<\/script>/gs, "");
  delete document.documentElement.dataset.surface;
  invoke.mockReset(); listeners.clear();
  state.activeProject = { name: "Files", rootPath: "/project" } as ActiveProject;
  state.activeCleaningConfig = createDefaultCleaningConfig();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:fixture"), revokeObjectURL: vi.fn() }));
});

it("accepts a batch and extracts only after the explicit action", async () => {
  let records = [fixture(0, "scan_none"), fixture(1, "scan_none")];
  let count = 0;
  invoke.mockImplementation(async (cmd, args) => {
    switch (cmd) {
      case "get_project_files_command": return records;
      case "project_file_extraction_count_command": return count;
      case "recognise_project_files_command": return records.map(f => ({source_id: f.source.id, recognition: f.recognition}));
      case "accept_project_file_batch_command":
        expect(args.ids).toEqual(["0", "1"]); expect(args.profile).toBe("force_ocr");
        records = records.map(f => ({ ...f, source: { ...f.source, file_intake: { ...f.source.file_intake!, accepted_profile: "force_ocr" } }}));
        count = 2; return null;
      case "extract_project_file_batches_command":
        records = records.map(f => ({ ...f, source: { ...f.source, status: "text_extracted", pdf_profile: "force_ocr", file_intake: { ...f.source.file_intake!, awaiting_extraction: false } }}));
        count = 0; return { extracted: 2, failures: [] };
      case "cancel_file_trial_command": case "cancel_file_recognition_command": return null;
      default: throw Error(cmd);
    }
  });
  const files = new FilesScreen(el("#prep-files-pane"), el(".prep-file-strip"), vi.fn(), vi.fn(async () => {}));
  initExtraction();
  await files.open("/project");
  await vi.waitFor(() => expect(el<HTMLButtonElement>('[data-action="accept"]').disabled).toBe(false));
  el<HTMLButtonElement>('[data-action="accept"]').click();
  await vi.waitFor(() => expect(files.extractionCount).toBe(2));
  expect(invoke.mock.calls.some(([cmd]) => cmd === "extract_project_file_batches_command")).toBe(false);
  await files.extract();
  expect(files.extractionCount).toBe(0);
  expect(el("#prep-extraction .pdf-run-title").textContent).toBe("Text extracted from 2 files.");
  files.close();
});

it("virtualises two thousand files, moves one and keeps the measured evidence", async () => {
  let records = Array.from({ length: 2_000 }, (_, i) => fixture(i, "not_certain"));
  invoke.mockImplementation(async (cmd, args) => {
    switch (cmd) {
      case "get_project_files_command": return records;
      case "project_file_extraction_count_command": return 0;
      case "recognise_project_files_command": return [];
      case "move_recognised_source_command": {
        expect(args.sourceId).toBe("0"); expect(args.movedTo).toBe("digital1");
        records = records.map(f => f.source.id === "0" ? { ...f, recognition: { ...f.recognition!, moved_to: "digital1" }} : f);
        return null;
      }
      case "run_file_trial_command": return [];
      default: return null;
    }
  });
  const files = new FilesScreen(el("#prep-files-pane"), el(".prep-file-strip"), vi.fn(), vi.fn(async () => {}));
  await files.open("/project");
  await vi.waitFor(() => expect(el<HTMLSelectElement>('[data-field="move:0"]').disabled).toBe(false));
  expect(document.querySelectorAll(".files-list li").length).toBeLessThan(25);
  expect(el(".files-list").textContent).toContain("500 sampled letters");
  const move = el<HTMLSelectElement>('[data-field="move:0"]');
  move.value = "digital1"; move.dispatchEvent(new Event("input", {bubbles: true}));
  await vi.waitFor(() => expect(el('.files-batches [data-action="batch:digital1"]')?.textContent).toContain("1 file"));
  el<HTMLButtonElement>('.files-batches [data-action="batch:digital1"]').click();
  el<HTMLButtonElement>('[data-action="view:files"]').click();
  expect(el(".files-list").textContent).toContain("Moved");
  expect(el(".files-list").textContent).toContain("500 sampled letters");
  files.close();
});

it("uses the existing route for legacy texts and reopens a batch receiving an extracted file", () => {
  const accepted = fixture(0, "digital1");
  accepted.source.file_intake!.accepted_profile = "standard";
  const moved = fixture(1, "digital2");
  moved.source.status = "text_extracted";
  moved.source.extraction_route = "embedded_text";
  moved.source.file_intake = undefined;
  moved.recognition!.moved_to = "digital1";
  expect(currentProfile(moved)).toBe("standard");
  expect(batches([accepted, moved])[0].state).toBe("check");
});

it("uses compact row geometry for plain files and reaches the last file without changing the count", async () => {
  const records: FileBatchSource[] = Array.from({ length: 2000 }, (_, i) => {
    const kind = (["txt", "html", "docx"] as const)[i % 3];
    return { source: { ...fixture(i, "digital1").source, kind, extension: kind,
      file_name: `file-${i}.${kind}`, status: "processed", file_intake: undefined }, recognition: null };
  });
  invoke.mockImplementation(async command => {
    if (command === "get_project_files_command") return records;
    if (command === "project_file_extraction_count_command") return 0;
    if (command === "recognise_project_files_command") return [];
    throw Error(command);
  });
  const files = new FilesScreen(el("#prep-files-pane"), el(".prep-file-strip"), vi.fn(), vi.fn(async () => {}));
  try {
    await files.open("/project");
    const list = el(".files-list");
    Object.defineProperty(list, "clientHeight", { value: 480, configurable: true });
    expect(list.dataset.compact).toBe("true");
    expect(list.style.getPropertyValue("--files-row-height")).toBe("48px");
    for (const scrollTop of [0, 960, 48 * 2000 - 480]) {
      list.scrollTop = scrollTop;
      list.dispatchEvent(new Event("scroll"));
      const rows = [...list.querySelectorAll<HTMLElement>("li")];
      const before = parseInt(el(".files-before").style.getPropertyValue("--files-spacer"));
      const after = parseInt(el(".files-after").style.getPropertyValue("--files-spacer"));
      expect(before + rows.length * 48 + after).toBe(2000 * 48);
      expect(rows.length).toBeLessThanOrEqual(18);
      expect(rows[0].dataset.row).toBe(String(before / 48));
      expect(rows.at(-1)?.dataset.row).toBe(String(1999 - after / 48));
      expect(files.status).toContain("2,000 of 2,000 files ready");
    }
    expect(list.querySelector("li:last-child")?.getAttribute("data-row")).toBe("1999");
  } finally {
    files.close();
  }
});
