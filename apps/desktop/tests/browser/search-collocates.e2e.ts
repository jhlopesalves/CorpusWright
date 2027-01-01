import { expect } from "@wdio/globals";
import type { ConcordanceCollocateRow } from "../../src/generated/ConcordanceCollocateRow.js";
import type { ConcordanceCollocationResult } from "../../src/generated/ConcordanceCollocationResult.js";
import { buildAnalysis, openProject, pageFunction, startApplication, view } from "./application.js";

const row = (surface: string, g2: number, logRatio: number) => ({
  surface, collocateFrequency: 1200, o11: 90, o12: 910, o21: 1110, o22: 97_890,
  mi: 2.9, mi3: 15.9, tScore: 8.2, zScore: 22.5, g2, logRatio,
  positionCounts: { left: [10, 10, 10, 10, 5], right: [5, 10, 10, 10, 10] },
}) satisfies ConcordanceCollocateRow;
// Deliberately varied scores exercise formatting rather than the calculation of measures.
const attracted = [row("garden", 1_234_567.89, 3.72), row("field", 11_362.69, 0.92), row("gate", 9.5, 0.01)];
const neutral = { ...row("path", 0, 0), collocateFrequency: 1000, o11: 10, o12: 990, o21: 990, o22: 98_010,
  mi: 0, mi3: Math.log2(100), tScore: 0, zScore: 0,
  positionCounts: { left: [2, 1, 1, 1, 0], right: [2, 1, 1, 1, 0] } };
const repelled = { ...row("road", 3, -0.92), o11: 6, o12: 994, o21: 1194, o22: 97_806,
  mi: -1, mi3: 4.17, tScore: -2.45, zScore: -1.73,
  positionCounts: { left: [1, 1, 1, 0, 0], right: [1, 1, 1, 0, 0] } };
const rows = [...attracted, neutral, repelled];
const collocation = { fNode: 100, r1: 1000, n: 100_000, scopedTotalTokens: 100_100, totalCandidates: rows.length, rows,
  associationRows: attracted, associationCandidates: attracted.length } satisfies Pick<ConcordanceCollocationResult,
    "fNode" | "r1" | "n" | "totalCandidates" | "rows" | "associationRows" | "associationCandidates"> & { scopedTotalTokens: number };
const measures = [
  ["g2", "G²", ["1,234,568", "11,363", "10"]], ["logRatio", "Log ratio", ["3.72", "0.92", "0.01"]],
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
      await expect($$(".collocates-rows .collocate")).toBeElementsArrayOfSize(attracted.length);

      const cases = [...measures.map(([measure, label, scores]) => ({ measure, label, scores, by: "association" as const })),
        { measure: "logRatio", label: "Log ratio", scores: ["3.72", "0.92", "0.01", "0.00", "−0.92"], by: "nearQuery" as const }];
      for (const { measure, label, scores, by } of cases) {
        await $(".search-collocates select").selectByAttribute("value", measure);
        await expect($('.collocates-order[data-by="association"]')).toHaveText(label);
        if (by === "nearQuery") await $('.collocates-order[data-by="nearQuery"]').click();
        const expectedRows = by === "association" ? attracted : rows;
        await expect($$(".collocates-rows .collocate")).toBeElementsArrayOfSize(expectedRows.length);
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
              words: lines.map((line) => line.dataset.word),
              overflow: lines.filter((line) => [...line.children].some((cell) => cell.scrollWidth > cell.clientWidth + 1)).length,
              overlap: boxes.filter(({ cells }) => cells.some((cell, at) => at > 0 && cell.left < cells[at - 1]!.right - 0.5)).length,
              outside: boxes.filter(({ line, cells }) => cells.some((cell) => cell.left < line.left - 0.5 || cell.right > line.right + 0.5)).length,
              // Figures and positions that stand in one place can be compared.
              places: Math.max(...places),
              readable: boxes.every(({ cells }) => cells[1]!.width >= 24),
            };
          });
          expect({ measure, width, ...seen }).toEqual({
            measure, width, scores, words: expectedRows.map(({ surface }) => surface), cutOptions: [], overflow: 0, overlap: 0, outside: 0, places: 1, readable: true,
          });
        }
      }
    });
  }
});
