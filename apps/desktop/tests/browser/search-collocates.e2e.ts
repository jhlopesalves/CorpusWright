import { expect } from "@wdio/globals";
import type { ConcordanceCollocateRow } from "../../src/generated/ConcordanceCollocateRow.js";
import type { ConcordanceResult } from "../../src/generated/ConcordanceResult.js";
import { buildAnalysis, openProject, pageFunction, startApplication, view } from "./application.js";

const row = (surface: string, g2: number, logRatio: number) => ({
  surface, collocateFrequency: 1200, o11: 90, o12: 910, o21: 1110, o22: 97_890,
  mi: 2.9, mi3: 15.9, tScore: 8.2, zScore: 22.5, g2, logRatio,
  positionCounts: { left: [10, 10, 10, 10, 5], right: [5, 10, 10, 10, 10] },
}) satisfies Partial<ConcordanceCollocateRow>;
const rows = [row("garden", 1_234_567.89, 3.72), row("field", 11_362.69, -0.92), row("gate", 9.5, 0)];
const collocation = { fNode: 100, r1: 1000, n: 100_000, scopedTotalTokens: 100_100, totalCandidates: rows.length, rows };
const lines = {
  totalHits: 100, documentsWithHits: 1, selectedDocumentsTotal: 8, selectedTokensTotal: 2000,
  dp: 0.5, dispersionLabel: "", topDocumentShare: 1, offset: 0, rows: [],
  distribution: { items: [], totalDocuments: 0, offset: 0, limit: 10, maxRatePer10k: 0 },
} satisfies Partial<ConcordanceResult>;

describe("the collocates in Search", () => {
  for (const fontSize of [12, 16, 20]) {
    it(`show the measure and every score whole at a text size of ${fontSize}`, async () => {
      await startApplication(fontSize);
      await openProject();
      await buildAnalysis();
      const search = await browser.tauri.mock("search_concordance_command");
      await search.mockImplementation(pageFunction(`return { ...args.query, ...${JSON.stringify(lines)} };`));
      const collocates = await browser.tauri.mock("query_concordance_collocations_command");
      await collocates.mockImplementation(pageFunction(`return { ...args.query, ...${JSON.stringify(collocation)} };`));
      await view("search").click();
      await $("#concordance-query-input").setValue("path");
      await $("#concordance-search-button").click();
      await expect($$(".concordance-collocation-row")).toBeElementsArrayOfSize(rows.length);
      await expect($("#concordance-collocations-summary")).toHaveText(
        expect.stringContaining("100 occurrences, 1,000 tokens in the windows, 100,000 tokens outside the query"));

      for (const [measure, label] of [["g2", "G²"], ["logRatio", "log ratio"]] as const) {
        await $("#concordance-collocation-measure").selectByAttribute("value", measure);
        await expect($("#concordance-collocations-table-head")).toHaveText(expect.stringContaining(label));
        await expect($$(".concordance-collocation-score-track")).toBeElementsArrayOfSize(rows.length);
        for (const width of [760, 1024, 1200, 1920]) {
          await browser.setViewport({ width, height: 800 });
          const seen = await browser.execute(async () => {
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const select = document.querySelector<HTMLSelectElement>("#concordance-collocation-measure")!;
            const style = getComputedStyle(select);
            const context = document.createElement("canvas").getContext("2d")!;
            context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            const cells = [...document.querySelectorAll<HTMLElement>(".concordance-collocation-score")];
            const boxes = cells.map((cell) => {
              const [value, track] = [...cell.children].map((child) => child.getBoundingClientRect());
              return { cell: cell.getBoundingClientRect(), value: value!, track: track! };
            });
            return {
              cutOptions: [...select.options].map(({ text }) => text)
                .filter((text) => context.measureText(text).width > room),
              overflow: cells.filter((cell) => cell.scrollWidth > cell.clientWidth).length,
              overlap: boxes.filter(({ value, track }) => track.left < value.right).length,
              outside: boxes.filter(({ cell, value, track }) => value.left < cell.left || track.right > cell.right).length,
              // Bars in one place and of one length can be compared.
              places: new Set(boxes.map(({ track }) => `${track.left.toFixed(1)} ${track.width.toFixed(1)}`)).size,
              readable: boxes.every(({ track }) => track.width >= 24),
            };
          });
          expect({ measure, width, ...seen }).toEqual({
            measure, width, cutOptions: [], overflow: 0, overlap: 0, outside: 0, places: 1, readable: true,
          });
        }
      }
    });
  }
});
