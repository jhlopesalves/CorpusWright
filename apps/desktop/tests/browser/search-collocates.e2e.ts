import { expect } from "@wdio/globals";
import type { ConcordanceCollocateRow } from "../../src/generated/ConcordanceCollocateRow.js";
import { buildAnalysis, openProject, pageFunction, startApplication, view } from "./application.js";

const row = (surface: string, g2: number, logRatio: number) => ({
  surface, collocateFrequency: 1200, o11: 90, o12: 910, o21: 1110, o22: 97_890,
  mi: 2.9, mi3: 15.9, tScore: 8.2, zScore: 22.5, g2, logRatio,
  positionCounts: { left: [10, 10, 10, 10, 5], right: [5, 10, 10, 10, 10] },
}) satisfies Partial<ConcordanceCollocateRow>;
const rows = [row("garden", 1_234_567.89, 3.72), row("field", 11_362.69, -0.92), row("gate", 9.5, 0)];
const collocation = { fNode: 100, r1: 1000, n: 100_000, scopedTotalTokens: 100_100, totalCandidates: rows.length, rows };
const measures = [
  ["g2", "G²", ["1,234,568", "11,363", "10"]], ["logRatio", "Log ratio", ["3.72", "−0.92", "0.00"]],
  ["mi", "MI", ["2.90", "2.90", "2.90"]], ["mi3", "MI³", ["15.90", "15.90", "15.90"]],
  ["zScore", "z-score", ["22.50", "22.50", "22.50"]], ["tScore", "t-score", ["8.20", "8.20", "8.20"]],
] as const;

describe("the collocates in Search", () => {
  for (const fontSize of [12, 16, 20]) {
    it(`show the measure and every score whole at a text size of ${fontSize}`, async () => {
      await startApplication(fontSize);
      await openProject();
      await buildAnalysis();
      const collocates = await browser.tauri.mock("query_concordance_collocations_command");
      await collocates.mockImplementation(pageFunction(`return { ...args.query, ...${JSON.stringify(collocation)} };`));
      await view("search").click();
      await $(".search-view .ask-query").setValue("path");
      await browser.keys("Enter");
      await $(".search-view").$("button=Collocates").click();
      await expect($$(".collocates-rows .collocate")).toBeElementsArrayOfSize(rows.length);

      for (const [measure, label, scores] of measures) {
        await $(".search-collocates select").selectByAttribute("value", measure);
        await expect($('.collocates-order[data-by="association"]')).toHaveText(label);
        await expect($$(".collocates-rows .collocate")).toBeElementsArrayOfSize(rows.length);
        for (const width of [760, 1024, 1200, 1920]) {
          await browser.setViewport({ width, height: 800 });
          const seen = await browser.execute(async () => {
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const select = [...document.querySelectorAll<HTMLSelectElement>(".search-view select")]
              .find((each) => each.offsetParent && [...each.options].some(({ value }) => value === "logRatio"))!;
            const style = getComputedStyle(select);
            const context = document.createElement("canvas").getContext("2d")!;
            context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            const lines = [...document.querySelectorAll<HTMLElement>(".collocates-rows .collocate")];
            const boxes = lines.map((line) => ({
              line: line.getBoundingClientRect(), // The frequency in the corpus leaves a narrow list.
              cells: [...line.children].map((cell) => cell.getBoundingClientRect()).filter(({ width }) => width > 0),
            }));
            const places = boxes[0]!.cells.map((_, at) =>
              new Set(boxes.map(({ cells }) => `${cells[at]!.right.toFixed(1)} ${at === 1 ? cells[at]!.width.toFixed(1) : ""}`)).size);
            return {
              // The box is as wide as the measure that it shows.
              cutOptions: [...select.selectedOptions].map(({ text }) => text).filter((text) => context.measureText(text).width > room + 1),
              scores: lines.map((line) => line.lastElementChild!.textContent),
              overflow: lines.filter((line) => [...line.children].some((cell) => cell.scrollWidth > cell.clientWidth + 1)).length,
              overlap: boxes.filter(({ cells }) => cells.some((cell, at) => at > 0 && cell.left < cells[at - 1]!.right - 0.5)).length,
              outside: boxes.filter(({ line, cells }) => cells.some((cell) => cell.left < line.left - 0.5 || cell.right > line.right + 0.5)).length,
              // Figures and positions that stand in one place can be compared.
              places: Math.max(...places),
              readable: boxes.every(({ cells }) => cells[1]!.width >= 24),
            };
          });
          expect({ measure, width, ...seen }).toEqual({
            measure, width, scores, cutOptions: [], overflow: 0, overlap: 0, outside: 0, places: 1, readable: true,
          });
        }
      }
    });
  }
});
