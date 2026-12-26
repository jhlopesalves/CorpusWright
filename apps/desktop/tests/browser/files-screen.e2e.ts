import { expect } from "@wdio/globals";
import { openProject, startApplication } from "./application.js";
import type { FileBatchSource } from "../../src/generated/FileBatchSource.js";

const file: FileBatchSource = {
  source: {
    id: "scan", path: "/tmp/scan.pdf", file_name: "scan.pdf", extension: "pdf", kind: "pdf",
    status: "unprocessed", reason_codes: [], extraction_route: "undecided", pdf_profile: null,
    ocr_quality: null, added_at: "", last_checked_at: null, last_processed_at: null,
    file_intake: { awaiting_extraction: true, set_aside: false, accepted_profile: null, suspended_exclusion: null },
  },
  recognition: { rule_version: 1, digest: "scan", moved_to: null, measured: {
    kind: "scan_none", reason: null, scanned_pages: 1, digital_pages: 0, scanned_with_text: 0,
    sampled_letters: 0, unmapped_share: 0, column_pages: 0, pages_with_lines: 0, odd_page: null,
    pages: [{ characters: 0, image_cover: .95, hidden_text: 0, origin: "scanned", detail: null }],
  }},
};

describe("Files in Prepare", () => {
  it("shows recognised batches and evidence, keeps the trial readable at every width, and accepts without extraction", async () => {
    await browser.setWindowSize(1440, 900);
    await startApplication();
    await openProject();
    const inventory = await browser.tauri.mock("get_project_files_command");
    await inventory.mockResolvedValue([file]);
    const recognise = await browser.tauri.mock("recognise_project_files_command");
    await recognise.mockResolvedValue([{ source_id: "scan", recognition: file.recognition }]);
    const count = await browser.tauri.mock("project_file_extraction_count_command");
    await count.mockResolvedValue(0);
    const trial = await browser.tauri.mock("run_file_trial_command");
    await trial.mockResolvedValue([{
      request_id: "2", source_id: "scan", file_name: "scan.pdf", page_index: 0,
      completed: 1, total: 1, image_key: "page", error: null,
      reading: { page_index: 0, image_width: 600, image_height: 900, embedded: null, ocr_error: null,
        ocr: { method: "ocr", text: "Ação e café.", marked_count: 1, mean_confidence: 71,
          words: [{ text: "Ação", bounds: { left: .1, top: .1, right: .3, bottom: .15 }, marked: true }] } },
    }]);
    const image = await browser.tauri.mock("file_trial_image_command");
    // A single transparent pixel; the trial's text and positions are the fixture under test.
    await image.mockResolvedValue(Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aK0AAAAASUVORK5CYII=", "base64")));
    const accept = await browser.tauri.mock("accept_project_file_batch_command");
    await accept.mockResolvedValue(null);
    const extract = await browser.tauri.mock("extract_project_file_batches_command");
    await extract.mockResolvedValue({ extracted: 1, failures: [] });
    await $("#prep-tab-files").click();
    await expect($(".files-reading")).toHaveText("Ação e café.");
    await expect($(".files-reading mark")).toHaveText("Ação");
    await expect($(".files-leaf img")).toHaveAttribute("alt", "The page, as an image");
    for (const width of [390, 760, 1024, 1440, 1920]) {
      await browser.setWindowSize(width, 850);
      const overflow = await browser.execute(() => {
        const p = document.querySelector<HTMLElement>("#prep-files-pane")!;
        return p.scrollWidth - p.clientWidth;
      });
      expect(overflow).toBeLessThanOrEqual(1);
    }
    await $('[data-action="view:files"]').click();
    await expect($(".files-list")).toHaveText(expect.stringContaining("Images cover up to 95.0%"));
    await $('[data-action="view:trial"]').click();
    await $('[data-action="accept"]').click();
    await browser.waitUntil(async () => { await accept.update(); return accept.mock.calls.length === 1; });
    expect(accept.mock.calls[0][0]).toMatchObject({ ids: ["scan"], profile: "force_ocr" });
    await extract.update();
    expect(extract.mock.calls).toHaveLength(0);
  });
});
