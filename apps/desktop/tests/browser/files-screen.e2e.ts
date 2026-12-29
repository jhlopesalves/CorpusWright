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

describe("Compact file rows", () => {
  for (const fontSize of [12, 16, 20]) {
    it(`keeps each file reachable at text size ${fontSize} in wide and narrow windows`, async () => {
      await browser.setWindowSize(1440, 900);
      await startApplication(fontSize);
      await openProject();
      const records: FileBatchSource[] = Array.from({ length: 2000 }, (_, i) => {
        const kind = (["txt", "html", "docx"] as const)[i % 3];
        return { source: { ...file.source, id: String(i), path: `/tmp/file-${i}.${kind}`, file_name: `file-${i}.${kind}`,
          extension: kind, kind, status: "processed", file_intake: undefined }, recognition: null };
      });
      await (await browser.tauri.mock("get_project_files_command")).mockResolvedValue([...records, file]);
      await (await browser.tauri.mock("recognise_project_files_command")).mockResolvedValue([{source_id: file.source.id, recognition: file.recognition}]);
      await (await browser.tauri.mock("project_file_extraction_count_command")).mockResolvedValue(0);
      await (await browser.tauri.mock("run_file_trial_command")).mockResolvedValue([]);
      await (await browser.tauri.mock("cancel_file_trial_command")).mockResolvedValue(null);
      await (await browser.tauri.mock("cancel_file_recognition_command")).mockResolvedValue(null);
      await $("#prep-tab-files").click();
      await expect($(".files-batches [data-action='batch:plain']")).toHaveText(expect.stringContaining("2,000 files"));
      await expect($(".files-list li")).toBeDisplayed();
      for (const width of [1440, 390]) {
        await browser.setWindowSize(width, 900);
        for (const theme of ["light", "dark"]) {
          const actual = await browser.execute(() => document.documentElement.dataset.theme ?? "");
          if (!actual.endsWith(theme)) await $("#theme-toggle").click();
          const spacing = await browser.execute(() => {
            const chip = document.querySelector<HTMLElement>('.prep-file-strip [data-action="batch:plain"]')!;
            const bar = chip.querySelector("i")!.getBoundingClientRect();
            const label = chip.querySelector("small")!.getBoundingClientRect();
            return label.top - bar.bottom + parseFloat(getComputedStyle(chip.querySelector("small")!).paddingTop);
          });
          expect(spacing).toBeGreaterThanOrEqual(8);
          for (const fraction of [0, .5, 1]) {
            await browser.execute((fraction) => {
              const list = document.querySelector<HTMLElement>(".files-list")!;
              list.scrollTop = (list.scrollHeight - list.clientHeight) * fraction;
              list.dispatchEvent(new Event("scroll"));
            }, fraction);
            await browser.waitUntil(async () => browser.execute(() => {
              const list = document.querySelector<HTMLElement>(".files-list")!;
              const rows = [...list.querySelectorAll<HTMLElement>("li")];
              const first = Number(rows[0]?.dataset.row), last = Number(rows.at(-1)?.dataset.row);
              return first * 48 <= list.scrollTop + 1 && (last + 1) * 48 >= Math.min(list.scrollHeight, list.scrollTop + list.clientHeight) - 1;
            }));
            const measured = await browser.execute(() => {
              const list = document.querySelector<HTMLElement>(".files-list")!, rows = [...list.querySelectorAll<HTMLElement>("li")];
              return { total: list.scrollHeight, count: rows.length, heights: rows.map(row => row.getBoundingClientRect().height),
                first: rows[0].dataset.row, last: rows.at(-1)?.dataset.row, width: list.scrollWidth - list.clientWidth,
                cropped: rows.some(row => row.firstElementChild!.scrollHeight > row.firstElementChild!.clientHeight + 1) };
            });
            expect(measured.total).toBe(2000 * 48);
            expect(measured.count).toBeLessThan(30);
            expect(measured.heights.every(h => h === 48)).toBe(true);
            expect(measured.width).toBeLessThanOrEqual(1);
            expect(measured.cropped).toBe(false);
            if (fraction === 0) expect(measured.first).toBe("0");
            if (fraction === 1) expect(measured.last).toBe("1999");
          }
        }
      }
      await $(".files-batches [data-action='batch:scan_none']").click();
      await $("[data-action='view:files']").click();
      await expect($(".files-list li")).toBeDisplayed();
      expect(await browser.execute(() => document.querySelector(".files-list li")!.getBoundingClientRect().height)).toBe(112);
      expect(await $(".files-detail [role='alert']").isExisting()).toBe(false);
    });
  }
});
