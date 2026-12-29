import { beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { FileBatchSource } from "../../src/generated/FileBatchSource";
import type { PdfKind } from "../../src/generated/PdfKind";
import type { TrialEvent } from "../../src/features/prepare/screen/file-trial";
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
function trial(request: string, source: string, confidence: number, completed: number): TrialEvent {
  return { request_id: request, source_id: source, file_name: `file-${source}.pdf`, page_index: 0, image_key: source, error: null, completed, total: 2,
    reading: { page_index: 0, image_width: 600, image_height: 900, embedded: null, ocr_error: null, ocr: {
      method: "ocr", text: "Ação e café.", mean_confidence: confidence, marked_count: 1,
      words: [{ text: "Ação", bounds: {left: .1, top: .1, right: .2, bottom: .15}, marked: true },
        { text: "e", bounds: null, marked: false }, { text: "café.", bounds: null, marked: false }],
    }} };
}
beforeEach(() => {
  document.body.innerHTML = readFileSync("index.html", "utf8").split("<body>")[1].replace(/<script.*?<\/script>/gs, "");
  delete document.documentElement.dataset.surface;
  invoke.mockReset(); listeners.clear();
  state.activeProject = { name: "Files", rootPath: "/project" } as ActiveProject;
  state.activeCleaningConfig = createDefaultCleaningConfig();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:fixture"), revokeObjectURL: vi.fn() }));
});

it("shows partial trial results, accepts a batch and extracts only after the explicit action", async () => {
  let records = [fixture(0, "scan_none"), fixture(1, "scan_none")];
  let count = 0;
  let finish!: (events: TrialEvent[]) => void;
  let request = "";
  invoke.mockImplementation(async (cmd, args) => {
    switch (cmd) {
      case "get_project_files_command": return records;
      case "project_file_extraction_count_command": return count;
      case "recognise_project_files_command": return records.map(f => ({source_id: f.source.id, recognition: f.recognition}));
      case "run_file_trial_command": request = args.requestId; return new Promise(resolve => { finish = resolve; });
      case "file_trial_image_command": return [1, 2, 3];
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
  await vi.waitFor(() => expect(request).not.toBe(""));
  emit("file-trial-page", trial(request, "0", 96, 1));
  await vi.waitFor(() => expect(el(".files-reading")?.textContent).toBe("Ação e café."));
  expect(el(".files-reading mark").textContent).toBe("Ação");
  expect(el(".files-count").textContent).toContain("3 words");
  expect(el(".files-detail").textContent).toContain("1 of 2 trial pages read.");
  emit("file-trial-page", trial(request, "1", 61, 2));
  finish([trial(request, "0", 96, 1), trial(request, "1", 61, 2)]);
  await vi.waitFor(() => expect(el(".files-pages").textContent).toContain("file-1.pdf"));
  expect(el(".files-count").textContent).toContain("6 words");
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

it("cancels an unfinished trial and ignores late replies", async () => {
  const records = [fixture(0, "scan_none")];
  let finish!: (events: TrialEvent[]) => void;
  let request = "";
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === "get_project_files_command") return records;
    if (cmd === "project_file_extraction_count_command") return 0;
    if (cmd === "recognise_project_files_command") return [];
    if (cmd === "run_file_trial_command") { request = args.requestId; return new Promise(resolve => { finish = resolve; }); }
    return null;
  });
  const files = new FilesScreen(el("#prep-files-pane"), el(".prep-file-strip"), vi.fn(), vi.fn(async () => {}));
  await files.open("/project");
  await vi.waitFor(() => expect(request).not.toBe(""));
  files.close();
  expect(invoke).toHaveBeenCalledWith("cancel_file_trial_command");
  emit("file-trial-page", trial(request, "0", 45, 1));
  finish([trial(request, "0", 45, 1)]);
  await Promise.resolve();
  expect(document.querySelector(".files-reading")).toBeNull();
});

it("shows an empty project and reports unavailable OCR without implying zero mismatches", async () => {
  let records: FileBatchSource[] = [];
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === "get_project_files_command") return records;
    if (cmd === "project_file_extraction_count_command") return 0;
    if (cmd === "recognise_project_files_command") return [];
    if (cmd === "run_file_trial_command") {
      const p = trial(args.requestId, "0", 71, 1);
      p.reading!.embedded = { ...p.reading!.ocr!, method: "embedded", mean_confidence: null, marked_count: 0 };
      p.reading!.ocr = null;
      p.reading!.ocr_error = "OCR unavailable.";
      return [p];
    }
    if (cmd === "file_trial_image_command") return [1, 2, 3];
    return null;
  });
  const files = new FilesScreen(el("#prep-files-pane"), el(".prep-file-strip"), vi.fn(), vi.fn(async () => {}));
  await files.open("/project");
  await vi.waitFor(() => expect(files.status).toBe("No files."));
  expect(document.querySelectorAll(".files-batch")).toHaveLength(0);
  files.close();
  records = [fixture(0, "digital1")];
  await files.open("/project");
  await vi.waitFor(() => expect(el(".files-count")?.textContent).toContain("Comparison incomplete"));
  expect(el(".files-detail").textContent).toContain("OCR unavailable.");
  expect(el(".files-key").textContent).not.toContain("Different in the OCR");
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

it("omits timed-out pages from readings and navigation, without withholding the other page", async () => {
  const records = [fixture(0, "scan_none"), fixture(1, "scan_none")];
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === "get_project_files_command") return records;
    if (cmd === "project_file_extraction_count_command") return 0;
    if (cmd === "recognise_project_files_command") return [];
    if (cmd === "run_file_trial_command") {
      return [
        { ...trial(args.requestId, "0", 0, 1), reading: null, error: "Page trial timed out." },
        trial(args.requestId, "1", 82, 2),
      ];
    }
    if (cmd === "file_trial_image_command") return [1, 2, 3];
    return null;
  });
  const files = new FilesScreen(el("#prep-files-pane"), el(".prep-file-strip"), vi.fn(), vi.fn(async () => {}));
  await files.open("/project");
  await vi.waitFor(() => expect(el(".files-reading")?.textContent).toBe("Ação e café."));
  expect(el(".files-pages").textContent).toContain("file-1.pdf");
  expect(el(".files-pages").textContent).toContain("1 of 1");
  expect(el(".files-detail").textContent).toContain("1 trial page could not be read. file-0.pdf, page 1: Page trial timed out.");
  expect(el(".files-detail").textContent).toContain("1 of 2 trial pages read.");
  expect(el(".files-count").textContent).toContain("3 words");
  files.close();
});


it("sets aside and restores the portable batch without invoking PDF or OCR commands", async () => {
  document.documentElement.dataset.surface = "browser-app";
  let records: FileBatchSource[] = (["txt", "html", "docx"] as const).map((kind, i) => ({
    source: {
      ...fixture(i, "digital1").source, kind, extension: kind,
      file_name: `text-${i}.${kind}`, status: "processed",
      file_intake: undefined,
    },
    recognition: null,
  }));
  invoke.mockImplementation(async (command, args) => {
    if (command === "get_project_files_command") return records;
    if (command === "project_file_extraction_count_command") return 0;
    if (command === "set_project_files_aside_command") {
      expect(args.ids).toEqual(["0", "1", "2"]);
      records = records.map(f => ({ ...f, source: { ...f.source, file_intake: {
        awaiting_extraction: false, set_aside: args.aside, accepted_profile: null, suspended_exclusion: null,
      } } }));
      return null;
    }
    throw Error(command);
  });
  const refresh = vi.fn(async () => {});
  const files = new FilesScreen(el("#prep-files-pane"), el(".prep-file-strip"), vi.fn(), refresh);
  try {
    await files.open("/project");
    expect(el(".files-list").textContent).toContain("text-0.txt");
    expect(el(".files-list").textContent).toContain("text-1.html");
    expect(el(".files-list").textContent).toContain("text-2.docx");
    expect(files.status).toContain("3 of 3 files ready.");
    expect(document.querySelector('[data-action="view:trial"]')).toBeNull();
    expect(document.querySelector('[data-action="accept"]')).toBeNull();
    expect(document.querySelector('[data-field^="move:"]')).toBeNull();
    el<HTMLButtonElement>('[data-action="aside"]').click();
    await vi.waitFor(() => expect(files.status).toContain("0 of 3 files ready."));
    await vi.waitFor(() => expect(el<HTMLButtonElement>('[data-action="restore"]').disabled).toBe(false));
    el<HTMLButtonElement>('[data-action="restore"]').click();
    await vi.waitFor(() => expect(files.status).toContain("3 of 3 files ready."));
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "get_project_files_command", "project_file_extraction_count_command",
      "set_project_files_aside_command", "get_project_files_command", "project_file_extraction_count_command",
      "set_project_files_aside_command", "get_project_files_command", "project_file_extraction_count_command",
    ]);
  } finally {
    files.close();
    delete document.documentElement.dataset.surface;
  }
});


it("extracts pending portable text without invoking the PDF reader", async () => {
  document.documentElement.dataset.surface = "browser-app";
  let record: FileBatchSource = {
    source: { ...fixture(0, "digital1").source, kind: "txt", extension: "txt", file_name: "text.txt" },
    recognition: null,
  };
  invoke.mockImplementation(async (command) => {
    if (command === "get_project_files_command") return [record];
    if (command === "project_file_extraction_count_command") return Number(record.source.file_intake?.awaiting_extraction);
    if (command === "extract_project_file_batches_command") {
      record = { ...record, source: { ...record.source, status: "text_extracted",
        file_intake: { ...record.source.file_intake!, awaiting_extraction: false } } };
      return { extracted: 1, failures: [] };
    }
    throw Error(command);
  });
  const refresh = vi.fn(async () => {});
  const files = new FilesScreen(el("#prep-files-pane"), el(".prep-file-strip"), vi.fn(), refresh);
  try {
    await files.open("/project");
    expect(files.extractionCount).toBe(1);
    await files.extract();
    expect(files.extractionCount).toBe(0);
    expect(files.detail).toBe("Text extracted from 1 file.");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "get_project_files_command", "project_file_extraction_count_command",
      "extract_project_file_batches_command", "get_project_files_command",
      "project_file_extraction_count_command",
    ]);
  } finally {
    files.close();
    delete document.documentElement.dataset.surface;
  }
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
