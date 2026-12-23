import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));

it("opens a frequency row with the options of the list", async () => {
  const page = readFileSync("index.html", "utf8");
  document.body.innerHTML = page.slice(page.indexOf("<body"), page.lastIndexOf("<script"));
  const { state } = await import("../../src/app/state");
  const { dom } = await import("../../src/app/dom");
  const { handleFrequencyTableClick, refreshFrequencyPage } = await import(
    "../../src/features/analyse/workbench/frequency"
  );

  state.analysisCorpus = { annotationAvailable: true, documentCount: 2 } as typeof state.analysisCorpus;
  invoke.mockImplementation(async (command: string) => command === "query_frequency_list_command"
    ? {
      totalTerms: 1, scopedTotalTypes: 1, offset: 0, limit: 200, selectedDocumentCount: 2,
      totalDocumentCount: 2, scopedTotalTokens: 10, queryError: null, notices: [],
      items: [{
        token: "run", frequency: 2, documentFrequency: 2, ratePer10k: 1, ratePerMillion: 1, dispersion: 0,
      }],
    }
    : { token: "run", totalDocuments: 0, offset: 0, limit: 100, items: [], maxRatePer10k: 0, maxRatePerMillion: 0 });
  const sent = (command: string) => invoke.mock.calls.findLast(([name]) => name === command)?.[1];

  dom.frequencyGroupBySelect.value = "lemma";
  dom.frequencyTokenClassSelect.value = "includeNumerals";
  dom.frequencyPosFilterSelect.value = "NOUN";
  await refreshFrequencyPage();
  const { query: list } = sent("query_frequency_list_command");
  expect(list).toMatchObject({ groupBy: "lemma", tokenClass: "includeNumerals", posFilter: "NOUN" });

  dom.frequencyTableBody.addEventListener("click", handleFrequencyTableClick);
  dom.frequencyTableBody.querySelector<HTMLElement>("[data-token='run'] td")!.click();
  const { selection, groupBy, caseFold, language, tokenClass, posFilter } = list;
  expect(sent("query_term_distribution_command")).toMatchObject({
    token: "run", selection, groupBy, caseFold, language, tokenClass, posFilter,
  });
});
