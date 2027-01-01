import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OverviewDistributionEvidenceQuery } from "../../src/features/analyse/ipc";
import { CorpusScreen, type CorpusScreenState } from "../../src/features/analyse/corpus/screen";
import { TextsTable } from "../../src/features/analyse/corpus/texts-table";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { evidencePage, knownAnswers, twelveAnswers } from "../known-corpus";
import { knownTexts } from "../known-texts";

// The formulas are refused in a page without a doctype, which is looked at once, on import.
vi.hoisted(() => Object.defineProperty(document, "compatMode", { value: "CSS1Compat", configurable: true }));
const ipc = vi.hoisted(() => ({
  defaultAnalysisDocumentSelection: vi.fn(() => ({ allDocuments: true, ids: [], excludedIds: [] })),
  queryAnalysisDocuments: vi.fn(),
  queryCorpusProfile: vi.fn(),
  queryDocumentGroups: vi.fn(),
  queryOverviewDistribution: vi.fn(),
  queryOverviewDistributionEvidence: vi.fn(),
  queryVocabularyMap: vi.fn(),
}));
vi.mock("../../src/features/analyse/ipc", () => ipc);
const saveSvgFile = vi.hoisted(() => vi.fn());
vi.mock("../../src/plots/save-svg", () => ({ saveSvgFile }));

const { overview } = knownAnswers;
const config = createDefaultCleaningConfig();
const built: CorpusScreenState = {
  name: "Garden texts", description: null, overview, config,
  stale: false, building: false, progress: null, notice: null, subcorpus: null, whole: true,
};
const actions = { build: vi.fn(), openPrepare: vi.fn(), search: vi.fn(), openText: vi.fn(), chooseSubcorpus: vi.fn() };
let root: HTMLElement;
let screen: CorpusScreen;

const one = <E extends Element = HTMLElement>(selector: string, from: ParentNode = root): E => {
  const found = from.querySelector<E>(selector);
  if (!found) throw new Error(`${selector} is missing`);
  return found;
};
const all = (selector: string, from: ParentNode = root): HTMLElement[] => [...from.querySelectorAll<HTMLElement>(selector)];
const words = (selector: string, from: ParentNode = root): string[] => all(selector, from).map((element) => element.textContent ?? "");
const figure = (id: string): HTMLElement => one(`[data-figure="${id}"]`);
const named = (label: string, from: ParentNode = root): HTMLButtonElement => {
  const found = all("button", from).find((button) => button.textContent === label);
  if (!found) throw new Error(`No button ${label}`);
  return found as HTMLButtonElement;
};
const press = (target: Element, key: string): void => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve));
};
/** The values that the part of the profile shows, by name. */
const measures = (part: string): Record<string, string> => Object.fromEntries(
  all("dl > div", one(`.corpus-part[data-part="${part}"]`))
    .map((row) => [one("dt", row).textContent!, one("dd", row).textContent!]),
);

beforeEach(() => {
  // There is no layout here, and nothing is drawn at a width of zero.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.scrollIntoView = vi.fn();
  Object.values(actions).forEach((action) => action.mockReset());
  ipc.queryVocabularyMap.mockReset().mockImplementation(async () => knownAnswers.map);
  ipc.queryCorpusProfile.mockReset().mockImplementation(async () => knownAnswers.profile);
  ipc.queryDocumentGroups.mockReset().mockImplementation(async () => knownAnswers.groups);
  ipc.queryAnalysisDocuments.mockReset().mockImplementation(async () => knownAnswers.documents);
  ipc.queryOverviewDistribution.mockReset().mockImplementation(async () => knownAnswers.lengths);
  ipc.queryOverviewDistributionEvidence.mockReset().mockImplementation(
    async (query: OverviewDistributionEvidenceQuery) => evidencePage(knownAnswers, query),
  );
  document.body.innerHTML = '<section class="corpus-view"></section>';
  root = one(".corpus-view", document);
  screen = new CorpusScreen(root, actions);
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("the numbers on the screen", () => {
  beforeEach(async () => {
    screen.render(built);
    await settle();
  });

  it("are those that the texts were made with", () => {
    const tokens = knownTexts.flatMap((text) => text.words);
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    const occurring = (frequency: number): number => [...counts.values()].filter((count) => count === frequency).length;

    expect(tokens.length).toBe(2000);
    expect(one("h1").textContent).toBe("Garden texts");
    expect(one(".corpus-totals").textContent).toBe(`8 texts, 2,000 tokens, ${counts.size} types`);
    expect(measures("quality")).toEqual({
      "Texts analysed": "8 of 8", "Empty or failed": "0", "With warnings": "0",
      "Numeric-only types": "8", "Single-character types": "0",
    });
    expect(measures("length")).toEqual({
      Tokens: "2,000", "Median length": "180", "Shortest, longest": "100, 640",
      "Effective texts": "5.4", Gini: "0.34", "Coefficient of variation": "0.69",
    });
    expect(measures("vocabulary")).toMatchObject({
      Types: String(counts.size), Hapaxes: String(occurring(1)), "Dis legomena": String(occurring(2)),
    });
    const inEveryText = [...counts.keys()].filter((token) => knownTexts.every((text) => text.words.includes(token)));
    expect(measures("dispersion")).toMatchObject({ "In every text": String(inEveryText.length) });
    // The longest text has 640 of the 2,000 tokens and the three longest have 1,280.
    expect(one('[data-part="length"] .corpus-finding').textContent)
      .toBe("The longest text accounts for 32.0% of the tokens and the three longest for 64.0%. Effective number of texts: 5.4 of 8.");
  });

  it("distinguishes an unknown extraction warning count from zero", async () => {
    for (const [count, expected] of [[null, "Not available"], [0, "0"], [3, "3"]] as const) {
      screen.render({ ...built, overview: {
        ...overview, population: { ...overview.population, sourcesWithWarnings: count },
      } });
      await settle();
      expect(measures("quality")["With warnings"]).toBe(expected);
    }
  });

  it("are the core's own where the core gives them", () => {
    const { frequencyConcentration: frequency, lexicalSpectrum: lexical, dispersion } = overview;
    expect(measures("vocabulary")["Median MATTR"]).toBe(lexical.mattrMedian!.toFixed(2));
    expect(measures("vocabulary")["Median MTLD"]).toBe(lexical.mtldMedian!.toFixed(1));
    expect(measures("frequency")).toEqual({
      "Top 10 types": `${(frequency.top10Coverage! * 100).toFixed(1)}%`,
      "Top 100 types": "none",
      "Top 1,000 types": "none",
      Entropy: `${frequency.shannonEntropyBits!.toFixed(2)} bits`,
      "Normalised entropy": frequency.evennessJ!.toFixed(2),
      "Equivalent vocabulary": String(Math.round(frequency.effectiveVocabularyEntropy!)),
    });
    expect(measures("dispersion")["Median DP"]).toBe(dispersion.medianDp!.toFixed(2));
    expect(words(".corpus-fact span")).toEqual([
      "12.5% numeric-only types",
      "2 of 8 texts account for half of the tokens",
      `${(lexical.hapaxShare! * 100).toFixed(1)}% of types occur once`,
      `${frequency.exactTargetCrossings[0]!.firstRank} types account for half of the tokens`,
      `Median DP ${dispersion.medianDp!.toFixed(2)}`,
    ]);
  });

  it("displays defined zero entropy and distinguishes undefined normalised entropy", async () => {
    screen.render({
      ...built,
      overview: {
        ...overview,
        frequencyConcentration: {
          ...overview.frequencyConcentration,
          shannonEntropyBits: 0,
          evennessJ: null,
          effectiveVocabularyEntropy: 1,
        },
      },
    });
    await settle();
    expect(measures("frequency")).toMatchObject({
      Entropy: "0.00 bits", "Normalised entropy": "none", "Equivalent vocabulary": "1",
    });
  });

  it("describe each subcorpus with one row, and one dot for each text", () => {
    const rows = all(".corpus-groups li");
    expect(rows.map((row) => [one("b", row).textContent, ...words("small span", row)])).toEqual([
      ["Reports", "4 texts", "1,480 tokens"],
      ["Letters", "4 texts", "520 tokens"],
    ]);
    expect(rows.map((row) => row.querySelectorAll("circle").length)).toEqual([4, 4]);
  });

  it("choose a subcorpus for Words and Search, and stay those of the whole corpus", () => {
    const lead = one(".corpus-profile .corpus-lead");
    const values = words("dd");
    expect(words(".corpus-group b")).toEqual(["Reports", "Letters"]);
    named("Letters4 texts520 tokens").click();
    expect(actions.chooseSubcorpus).toHaveBeenCalledWith(1);
    const row = all(".corpus-group")[1]!;
    row.focus();

    screen.render({ ...built, subcorpus: 1, whole: false });
    expect(all(".corpus-group").map((each) => each.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
    expect(document.activeElement).toBe(row);
    expect(lead.textContent).toBe("Descriptive statistics for the whole corpus, independent of the selected subcorpus. Quality, balance and representativeness depend on the sampling design.");
    expect(words("dd")).toEqual(values);

    screen.render({ ...built, whole: false });
    expect(lead.textContent).toContain("independent of the selected texts.");
    screen.render(built);
    expect(all(".corpus-group").map((each) => each.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
    expect(lead.textContent).toBe("Descriptive statistics for the whole corpus. Quality, balance and representativeness depend on the sampling design.");
  });

  it("give the marks of each figure", () => {
    const { profile, lengths } = knownAnswers;
    expect(all("rect", figure("lengths"))).toHaveLength(lengths.histogramBins.length);
    expect(words(".corpus-say", figure("lengths"))).toEqual(["Median 180"]);
    expect(words(".corpus-say", figure("lorenz"))).toEqual(["2 longest texts: half of the tokens", "Equal lengths"]);
    expect(words(".corpus-say", figure("spectrum"))[0]).toBe("Once: 24 types");
    expect(all("circle", figure("spectrum"))).toHaveLength(profile.frequencySpectrum.length);
    // The order of the files is thin and the mean of all orders is thick. Eight texts have no fitted curve.
    const { points, meanPoints } = overview.vocabularyGrowth;
    const steps = all(".corpus-curve", figure("growth")).map((curve) =>
      [curve.classList.contains("is-thin"), curve.getAttribute("d")!.match(/[ML]/g)!.length]);
    expect(steps).toEqual([[true, points.length], [false, meanPoints.length]]);
    expect(all("input, .corpus-fit", figure("growth"))).toEqual([]);
    expect(one("figcaption", figure("growth")).textContent)
      .toBe("Types found as the texts are read. Thick line: mean of all orders of the texts. Thin line: order of the files.");
    expect(words(".corpus-say", figure("mattr"))).toEqual([`Median ${overview.lexicalSpectrum.mattrMedian!.toFixed(2)}`]);
    expect(words(".corpus-word", figure("zipf"))).toEqual(["the", profile.coverageCurve.find(({ rank }) => rank === 10)!.token]);
    expect(words(".corpus-say", figure("coverage"))).toEqual(
      overview.frequencyConcentration.exactTargetCrossings.map(({ targetShare, firstRank }) => `${Math.round(targetShare * 100)}%: ${firstRank} types`),
    );
    // Four types occur 10 to 29 times: too few for percentiles.
    expect(words(".corpus-row", figure("bands"))).toEqual(["30 to 99"]);
    const band = profile.dispersionBands.find(({ typeCount }) => typeCount >= 5)!;
    const mark = one(".corpus-band-random", figure("bands"));
    const ring = one("circle", figure("bands"));
    const across = (name: string, element: Element): number => Number(element.getAttribute(name));
    expect(all(".corpus-band-random", figure("bands"))).toHaveLength(1);
    expect(across("x1", mark)).toBe(across("x2", mark));
    expect(Math.sign(across("x1", mark) - across("cx", ring)))
      .toBe(Math.sign(band.medianRandomDispersion! - band.percentiles!.p50));
    expect(one("figcaption", figure("bands")).textContent).toBe(
      "Ring: median. Thick bar: interquartile range. Thin line: 5th to 95th percentile. Vertical mark: median for random placement.");
    expect(words(".corpus-row", figure("range"))).toEqual(overview.dispersion.profileBuckets
      .filter(({ lowerBound }) => lowerBound <= 8).map(({ label }) => label.replace("–", " to ")));
  });

  it("change with the view of a figure", () => {
    named("Cumulative", figure("lengths")).click();
    expect(words(".corpus-say", figure("lengths")))
      .toEqual([knownAnswers.lengths.firstQuartile, 180, knownAnswers.lengths.thirdQuartile].map((value) => String(Math.round(value!))));
    named("Q–Q", figure("lengths")).click();
    expect(named("Q–Q", figure("lengths")).getAttribute("aria-pressed")).toBe("true");
    expect(words(".corpus-say", figure("lengths"))).toEqual(["Log-normal reference"]);
    expect(one("figcaption", figure("lengths")).textContent).toBe("Reference line: normal distribution of the logarithm of text length.");

    expect(figure("zipf").querySelector(".corpus-fit")).toBeNull();
    one<HTMLInputElement>("input", figure("zipf")).click();
    const { zipfExponent, rSquared } = overview.rankFrequency;
    expect(words(".corpus-say", figure("zipf"))).toEqual([`Slope −${zipfExponent!.toFixed(2)}, R² ${rSquared!.toFixed(2)}`]);
  });

  it("set the median DP against random placement", () => {
    const { medianDp, medianRandomDp, highDpFrequentTypes, frequentTypes } = overview.dispersion;
    expect(one('[data-part="dispersion"] .corpus-finding').textContent).toBe(
      `Types with ten or more occurrences: median DP ${medianDp!.toFixed(2)}, against ${medianRandomDp!.toFixed(2)} for random placement.`);
  });

  it("record how the analysis was built", () => {
    const rows = all(".corpus-record dl > div").map((row) => [one("dt", row).textContent, one("dd", row).textContent]);
    const { build } = overview;
    expect(rows.map(([name]) => name)).toEqual([
      "Built", "Sources in the project", "Sources included", "Empty or failed extractions",
      "Input", "Tokenisation", "Case", "Numbers and punctuation", "Lemmatisation", "Configuration version",
    ]);
    expect(rows.slice(1).map(([, value]) => value)).toEqual([
      "8", "8", "0",
      build.inputSource, build.tokenisation, build.caseHandling, build.numberPunctuationHandling, build.lemmatisation, "none",
    ]);
    expect(rows[0]![1]).toBe(new Date(build.snapshotDate!).toLocaleString("en-GB"));
    expect(root.querySelector(".corpus-record p, .corpus-record details")).toBeNull();
  });

  it("record the sources that were left out or read from the source text", () => {
    const recorded = (): Record<string, string> => Object.fromEntries(all(".corpus-record dl > div")
      .map((row) => [one("dt", row).textContent!, one("dd", row).textContent!]));
    expect(recorded()).not.toHaveProperty("Sources using source-text fallback");
    const population = {
      ...overview.population, sourcesInProject: 1012, includedInAnalysis: 1009, emptyOrFailed: 3, usingSourceTextFallback: 2,
    };
    screen.render({ ...built, overview: { ...overview, population } });
    expect(recorded()).toMatchObject({
      "Sources in the project": "1,012", "Sources included": "1,009",
      "Empty or failed extractions": "3", "Sources using source-text fallback": "2",
    });
  });

  it("are written in the terms of the screen", () => {
    for (const control of all("[data-term]", root)) {
      control.click();
      const seen = root.textContent!.replaceAll(overview.build.numberPunctuationHandling!, "");
      expect([control.dataset.term, ...seen.match(/.{0,30}(?:·|\b(?:[Dd]ocuments?|[Rr]egisters?)\b|NaN|Infinity|undefined).{0,30}/g) ?? []])
        .toEqual([control.dataset.term]);
    }
  });
});

describe("a corpus of ten texts or more", () => {
  const { vocabularyGrowth: growth, totalTypes } = twelveAnswers.overview;
  const caption = "Types found as the texts are read. Thick line: mean of all orders of the texts. Thin line: order of the files.";

  beforeEach(async () => {
    ipc.queryVocabularyMap.mockResolvedValue(twelveAnswers.map);
    ipc.queryCorpusProfile.mockResolvedValue(twelveAnswers.profile);
    ipc.queryDocumentGroups.mockResolvedValue(twelveAnswers.groups);
    ipc.queryAnalysisDocuments.mockResolvedValue(twelveAnswers.documents);
    ipc.queryOverviewDistribution.mockResolvedValue(twelveAnswers.lengths);
    screen.render({ ...built, overview: twelveAnswers.overview });
    await settle();
  });

  it("has a fitted curve, off at first, in both views", () => {
    const growthFigure = figure("growth");
    const input = one<HTMLInputElement>("input", growthFigure);
    expect(one("label", growthFigure).textContent).toBe("Fitted curve");
    expect(input.checked).toBe(false);
    expect(all(".corpus-fit, .corpus-say", growthFigure)).toEqual([]);
    expect(one("figcaption", growthFigure).textContent).toBe(caption);

    input.click();
    const atEnd = Math.round(growth.heapsK! * 3040 ** growth.heapsBeta!);
    const name = `β = ${growth.heapsBeta!.toFixed(2)}, R² ${growth.rSquared!.toFixed(3)}`;
    for (const view of ["Linear", "Logarithmic"]) {
      named(view, growthFigure).click();
      expect(words(".corpus-say", growthFigure)).toEqual([name]);
      // It starts where the mean of all orders does, at the mean length of a text, and ends with the corpus.
      const ends = (path: Element): string[] => {
        const places = path.getAttribute("d")!.split(/[ML]/).slice(1).map((place) => place.split(" ")[0]!);
        return [places[0]!, places.at(-1)!];
      };
      expect(ends(one(".corpus-fit", growthFigure))).toEqual(ends(one(".corpus-curve:not(.is-thin)", growthFigure)));
      expect(one("figcaption", growthFigure).textContent).toBe(
        `${caption} Dashed line: fitted curve, with ${atEnd} types at the end of the corpus, against ${totalTypes} observed.`);
    }

    input.click();
    expect(all(".corpus-fit, .corpus-say", growthFigure)).toEqual([]);
    expect(one("figcaption", growthFigure).textContent).toBe(caption);
  });

  it("gives its numbers in the method of vocabulary growth", () => {
    named("Method", figure("growth")).click();
    expect(one(".is-own annotation").textContent).toBe(
      `V\\approx ${growth.heapsK!.toFixed(2)}\\,N^{${growth.heapsBeta!.toFixed(3)}},\\quad R^2=${growth.rSquared!.toFixed(3)}`);
  });
});

describe("the lists of types", () => {
  const notes = (): string[] => all(".corpus-list > p:not(.corpus-words)").map((note) => note.textContent!);

  it("say how many are listed when there are more", async () => {
    const { profile } = knownAnswers;
    const cut = <List extends { totalCount: number }>(list: List): List => ({ ...list, totalCount: 1200 });
    ipc.queryCorpusProfile.mockResolvedValueOnce({
      ...profile, numericOnlyTypes: cut(profile.numericOnlyTypes), widespreadTypes: cut(profile.widespreadTypes),
    });
    screen.render(built);
    await settle();
    const [numeric, single, , widespread] = notes();
    expect(numeric).toBe("In descending order of frequency. Possible sources: page numbers, table cells, references and numerals in running text. The first 8 are listed.");
    expect(single).toBe("None in this corpus.");
    expect(widespread).toBe(`1,200 types, with DP and its random mean in parentheses. The first ${profile.widespreadTypes.items.length} are listed.`);
  });

  it("describes the empty concentration list without claiming a count", async () => {
    const profile = knownAnswers.profile;
    ipc.queryCorpusProfile.mockResolvedValueOnce({
      ...profile, frequentConcentratedTypes: {totalCount: 0, items: []},
    });
    screen.render(built);
    await settle();
    expect(notes()[2]).toBe("No types with at least 1,000 occurrences and DP above its random mean.");
    expect(all(".corpus-concentration-table")).toHaveLength(0);
  });

  it("describes only the types shown rather than all frequent candidates", async () => {
    const profile = knownAnswers.profile;
    const items = Array.from({length: 24}, (_, i) => ({
      token: `type${i}`, frequency: 1200, documentFrequency: 3, dispersion: .67, randomDp: .12,
    }));
    ipc.queryCorpusProfile.mockResolvedValueOnce({
      ...profile, frequentConcentratedTypes: {totalCount: 216, items},
    });
    screen.render(built);
    await settle();
    expect(notes()[2]).toBe("The 24 types with the largest positive differences between DP and its random mean, among types with at least 1,000 occurrences.");
    expect(all(".corpus-concentration-table tbody tr")).toHaveLength(24);
  });

  it("shows the approved concentration table with the random reference and opens Search", async () => {
    const profile = knownAnswers.profile;
    ipc.queryCorpusProfile.mockResolvedValueOnce({
      ...profile, frequentConcentratedTypes: {totalCount: 1, items: [
        {token: "example", frequency: 1200, documentFrequency: 3, dispersion: .67, randomDp: .12},
      ]},
    });
    screen.render(built);
    await settle();
    expect(notes()[2]).toBe("The type with the largest positive difference between DP and its random mean, among types with at least 1,000 occurrences.");
    expect(all(".corpus-concentration-table th").map(cell => cell.textContent)).toEqual(["Type", "Occurrences", "DP", "Random DP"]);
    expect(all(".corpus-concentration-table td").map(cell => cell.textContent)).toEqual(["example", "1,200", "0.67", "0.12"]);
    one(".corpus-concentration-table button").click();
    expect(actions.search).toHaveBeenLastCalledWith("example");
  });
  it("say nothing of it when all of them are listed", async () => {
    screen.render(built);
    await settle();
    expect(notes()).toHaveLength(4);
    expect(notes().filter((note) => note.includes("listed"))).toEqual([]);
  });
});

describe("words", () => {
  it("open Search from the lists, the map and the search field", async () => {
    screen.render(built);
    await settle();
    one(".corpus-words .corpus-word").click();
    expect(actions.search).toHaveBeenLastCalledWith(knownAnswers.profile.numericOnlyTypes.items[0]!.token);

    const query = one<HTMLInputElement>(".corpus-query");
    query.value = "  the garden ";
    one("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(actions.search).toHaveBeenLastCalledWith("the garden");
    query.value = " ";
    one("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(actions.search).toHaveBeenCalledTimes(2);

    const map = one(".corpus-map-canvas");
    map.focus();
    press(map, "Enter");
    one<HTMLButtonElement>(".corpus-map .corpus-tip button").click();
    expect(actions.search).toHaveBeenLastCalledWith("the");
  });
});

describe("points", () => {
  const announced = (): string => one('.corpus-announcer[role="status"]').textContent!;

  beforeEach(async () => {
    screen.render(built);
    await settle();
  });

  it("are read on both curves of vocabulary growth", () => {
    const plot = one<SVGSVGElement>("svg.corpus-plot", figure("growth"));
    const { points, meanPoints } = overview.vocabularyGrowth;
    const mean = (at: number): string => {
      const { documents, tokens, types } = meanPoints[at]!;
      return `Mean of all orders, ${Math.round(types)} types in ${documents} ${documents === 1 ? "text" : "texts"}, ${tokens.toLocaleString("en-GB")} tokens`;
    };
    plot.focus();
    expect(announced()).toBe(mean(0));
    press(plot, "ArrowRight");
    expect(announced()).toBe(mean(1));
    press(plot, "End");
    expect(announced()).toBe(mean(7));
    press(plot, "ArrowRight");
    expect(announced()).toBe(mean(7));
    // Up and down pass from one curve to the other, at the nearest number of tokens.
    press(plot, "ArrowUp");
    expect(announced()).toBe("Order of the files, 64 types in the first 2,000 tokens");
    press(plot, "ArrowLeft");
    expect(announced()).toBe(`Order of the files, ${points.at(-2)!.types} types in the first ${points.at(-2)!.tokens.toLocaleString("en-GB")} tokens`);
    press(plot, "ArrowDown");
    expect(announced()).toMatch(/^Mean of all orders/);
    press(plot, "ArrowDown");
    press(plot, "Home");
    expect(announced()).toBe("Order of the files, 1 type in the first 1 token");

    // The pointer finds the points of either curve where they are drawn.
    const drawn = (selector: string, at: number): [number, number] =>
      one(selector, plot).getAttribute("d")!.split(/[ML]/)[at + 1]!.split(" ").map(Number) as [number, number];
    const tip = one(".corpus-tip", figure("growth"));
    const point = ([clientX, clientY]: [number, number]): string => {
      plot.dispatchEvent(new MouseEvent("pointermove", { clientX, clientY, bubbles: true }));
      return tip.textContent!;
    };
    plot.blur();
    expect(point(drawn(".corpus-curve:not(.is-thin)", 2))).toBe("Mean of all orders46 types in 3 texts750 tokens");
    const middle = points.findIndex(({ tokens }) => tokens === 1024);
    expect(point(drawn(".corpus-curve.is-thin", middle))).toBe(`Order of the files${points[middle]!.types} types in the first1,024 tokens`);
  });

  it("are announced, and move with the arrows, Home and End", () => {
    const plot = one("svg.corpus-plot", figure("spectrum"));
    const points = knownAnswers.profile.frequencySpectrum;
    const spoken = (at: number): string => {
      const { frequency, typeCount } = points[at]!;
      return `${typeCount} ${typeCount === 1 ? "type occurs" : "types occur"} ${frequency === 1 ? "once" : `${frequency} times`}`;
    };
    plot.focus();
    expect(announced()).toBe(spoken(0));
    press(plot, "ArrowRight");
    expect(announced()).toBe(spoken(1));
    press(plot, "End");
    expect(announced()).toBe(spoken(points.length - 1));
    press(plot, "ArrowRight");
    expect(announced()).toBe(spoken(points.length - 1));
    press(plot, "Home");
    expect(announced()).toBe(spoken(0));
  });

  it("stay open after Enter until another one is chosen or Escape is pressed", () => {
    const plot = one("svg.corpus-plot", figure("coverage"));
    const tip = one(".corpus-tip", figure("coverage"));
    plot.focus();
    press(plot, "Enter");
    expect(tip.classList.contains("is-open")).toBe(true);
    plot.blur();
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe("The most frequent typeaccounts for 10.0% of the tokens");
    press(plot, "Escape");
    expect(tip.classList.contains("is-open")).toBe(false);

    plot.dispatchEvent(new MouseEvent("click", { clientX: 58, clientY: 250, bubbles: true }));
    expect(tip.classList.contains("is-open")).toBe(true);
    const first = tip.textContent;
    plot.dispatchEvent(new MouseEvent("click", { clientX: 700, clientY: 60, bubbles: true }));
    expect(tip.classList.contains("is-open")).toBe(true);
    expect(tip.textContent).not.toBe(first);
    plot.dispatchEvent(new MouseEvent("click", { clientX: 700, clientY: 60, bubbles: true }));
    expect(tip.classList.contains("is-open")).toBe(false);
  });

  it("are the types of the map", () => {
    const map = one(".corpus-map-canvas");
    map.focus();
    expect(announced()).toBe("the, 200 occurrences in 8 of 8 texts, DP 0.00, Random placement: 0.07");
    press(map, "ArrowLeft");
    expect(announced()).not.toContain("the, 200");
  });
});

describe("the lines of the map", () => {
  it("are drawn once, over the types and under the words, and not when the pointer moves", async () => {
    const calls: string[] = [];
    let dashes = 0;
    const context = {
      arc: () => calls.push("type"),
      setLineDash: (pattern: number[]) => { dashes = pattern.length; },
      stroke: () => calls.push(dashes ? "dashed" : "solid"),
      fillText: (text: string) => calls.push(text),
      measureText: (text: string) => ({ width: text.length * 8 }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(new Proxy(context, {
      get: (own, name) => own[name as keyof typeof own] ?? (() => undefined),
      set: () => true,
    }) as unknown as RenderingContext);
    screen.render(built);
    await settle();
    const lastType = calls.lastIndexOf("type");
    // The edges of both lines, the lines, and their names.
    expect(calls.slice(lastType + 1, lastType + 7))
      .toEqual(["solid", "solid", "solid", "dashed", "Lowest possible DP", "Random placement"]);
    expect(calls.slice(lastType + 7)).toContain("the");

    const drawn = calls.length;
    const map = one(".corpus-map-canvas");
    for (let x = 60; x < 780; x += 40) map.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: 200, bubbles: true }));
    expect(calls).toHaveLength(drawn);
    expect(one(".corpus-map-note p").textContent).toMatch(
      /top\. Solid line: lowest DP possible at each frequency\. Dashed line: mean DP when the occurrences are placed at random among the tokens\.$/);
  });

  it("are in the saved file, with their names", async () => {
    screen.render(built);
    await settle();
    saveSvgFile.mockClear();
    named("Save SVG", one(".corpus-map")).click();
    const content = saveSvgFile.mock.calls[0]![1]() as string;
    const file = new DOMParser().parseFromString(content, "image/svg+xml");
    const lines = [...file.querySelectorAll("path")];
    expect(lines.map((line) => line.getAttribute("stroke-dasharray"))).toEqual([null, null, null, "6 5"]);
    const written = [...file.querySelectorAll("text")].map((text) => text.textContent);
    expect(written).toEqual(expect.arrayContaining(["Lowest possible DP", "Random placement"]));
    expect(written.join(" ")).toContain("Dashed line: mean DP when the occurrences are placed at random among the tokens.");
  });
});

describe("the texts of a figure", () => {
  beforeEach(async () => {
    screen.render(built);
    await settle();
  });

  it("open below it, in the order of its value either way", async () => {
    const lengths = figure("lengths");
    const texts = named("Texts", lengths);
    expect(one(".corpus-texts", lengths).hidden).toBe(true);
    texts.click();
    await settle();
    expect(texts.getAttribute("aria-expanded")).toBe("true");
    expect(words("th", lengths)).toEqual(["Text", "Subcorpus", "Tokens"]);
    const rows = (): string[][] => all("tbody tr", lengths).map((row) => words("td", row));
    expect(rows()[0]).toEqual(["year.txt", "Reports", "640"]);
    expect(rows()[7]).toEqual(["first.txt", "Letters", "100"]);
    expect(one("[aria-sort]", lengths).getAttribute("aria-sort")).toBe("descending");
    one(".corpus-sort", lengths).click();
    await settle();
    expect(one("[aria-sort]", lengths).getAttribute("aria-sort")).toBe("ascending");
    expect(rows()[0]).toEqual(["first.txt", "Letters", "100"]);

    named("Texts", figure("mattr")).click();
    await settle();
    expect(words("th", figure("mattr"))).toEqual(["Text", "Subcorpus", "Tokens", "MATTR"]);
    expect(words("tbody tr:first-child td", figure("mattr"))).toEqual(["drains.txt", "Reports", "200", "0.343"]);
  });

  it("open from their rows, by the whole path of the file", async () => {
    const lengths = figure("lengths");
    named("Texts", lengths).click();
    await settle();
    expect(words("tbody .corpus-open-text", lengths)).toHaveLength(8);
    actions.openText.mockResolvedValueOnce(true);
    one('[aria-label="Open year.txt"]', lengths).click();
    await settle();
    const { sourcePath } = knownAnswers.documents.items.find(({ relativePath }) => relativePath.endsWith("year.txt"))!;
    expect(actions.openText).toHaveBeenCalledExactlyOnceWith(sourcePath);
    const status = one('.corpus-texts [role="status"]', lengths);
    expect(status.textContent).toBe("1 to 8 of 8 texts");

    actions.openText.mockResolvedValueOnce(false);
    one('[aria-label="Open first.txt"]', lengths).click();
    await settle();
    expect(status.textContent).toBe("first.txt is no longer in the project.");
  });

  it("have no button until their paths have arrived", async () => {
    let arrive: (documents: typeof knownAnswers.documents) => void = () => undefined;
    ipc.queryAnalysisDocuments.mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }));
    screen.render({ ...built, overview: { ...overview } });
    await settle();
    const lengths = figure("lengths");
    named("Texts", lengths).click();
    await settle();
    expect(words("tbody td:first-child", lengths)[0]).toBe("year.txt");
    expect(all("tbody button", lengths)).toHaveLength(0);
    arrive(knownAnswers.documents);
    await settle();
    expect(all("tbody button", lengths)).toHaveLength(8);
  });

  it("are those of the bar that is chosen, until the filter is cleared", async () => {
    const lengths = figure("lengths");
    const plot = one("svg.corpus-plot", lengths);
    const bins = knownAnswers.lengths.histogramBins;
    plot.focus();
    for (const [index, bin] of bins.entries()) {
      press(plot, "Home");
      for (let step = 0; step < index; step += 1) press(plot, "ArrowRight");
      press(plot, "Enter");
      await settle();
      expect(all("tbody tr", lengths), `bar ${index + 1}`).toHaveLength(bin.count);
      expect(one(".corpus-texts-filter span", lengths).textContent)
        .toBe(`${Math.round(bin.lowerBound)} to ${Math.round(bin.upperBound)} tokens, ${bin.count} ${bin.count === 1 ? "text" : "texts"}`);
      expect(all(".is-chosen", lengths)).toHaveLength(1);
    }
    named("Clear filter", lengths).click();
    await settle();
    expect(one(".corpus-texts-filter", lengths).hidden).toBe(true);
    expect(all("tbody tr", lengths)).toHaveLength(8);
    expect(all(".is-chosen", lengths)).toHaveLength(0);
    expect(one(".corpus-tip", lengths).hidden).toBe(true);
  });

  it("match every bar of the lexical diversity as well", async () => {
    const mattr = figure("mattr");
    const plot = one("svg.corpus-plot", mattr);
    const counts = overview.lexicalSpectrum.mattrDistribution!.counts.filter((count) => count > 0);
    plot.focus();
    for (const [index, count] of counts.entries()) {
      press(plot, "Home");
      for (let step = 0; step < index; step += 1) press(plot, "ArrowRight");
      press(plot, "Enter");
      await settle();
      expect(all("tbody tr", mattr)).toHaveLength(count);
    }
  });

  it("turn in pages, and a page seen before is not asked for again", async () => {
    const items = Array.from({ length: 45 }, (_, index) => ({
      documentId: index, documentName: `${index}.txt`, relativePath: `${index}.txt`,
      tokenCount: BigInt(45 - index), metricValue: 45 - index,
    }));
    const page = vi.fn(async (query: OverviewDistributionEvidenceQuery) => ({
      items: items.slice(query.offset, query.offset + query.limit), totalMatchingDocuments: 45, offset: query.offset, limit: query.limit,
    }));
    const table = new TextsTable({
      metric: "documentLength", title: "Lengths", page, subcorpus: () => null, hasSubcorpora: () => false,
      sourcePath: () => null, open: async () => true, onClear: () => undefined,
    });
    document.body.append(table.element);
    table.toggle();
    await settle();
    expect(words("th", table.element)).toEqual(["Text", "Tokens"]);
    const status = one('[role="status"]', table.element);
    expect(status.textContent).toBe("1 to 20 of 45 texts");
    named("Previous", table.element).click();
    named("Next", table.element).click();
    await settle();
    named("Next", table.element).click();
    await settle();
    expect(status.textContent).toBe("41 to 45 of 45 texts");
    named("Next", table.element).click();
    await settle();
    expect(status.textContent).toBe("41 to 45 of 45 texts");
    expect(page).toHaveBeenCalledTimes(3);
  });
});

describe("the method", () => {
  it("opens beside its figure with the numbers of the corpus, and gives the focus back", async () => {
    screen.render(built);
    await settle();
    const open = named("Method", figure("lorenz"));
    open.click();
    const panel = one(".corpus-method");
    expect(panel.hidden).toBe(false);
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(words("h3", panel)).toEqual(["In this corpus", "Symbols", "Calculation", "Interpretation", "Limitations"]);
    expect(one(".is-own annotation", panel).textContent).toBe("G=0.345");
    expect(document.activeElement).toBe(one("h2", panel));

    named("Coefficient of variation").click();
    expect(open.getAttribute("aria-expanded")).toBe("false");
    // A mean of 250 and a standard deviation of 172 give 0.69.
    expect(one(".is-own annotation", panel).textContent).toBe("\\mathrm{CV}=\\frac{172}{250}=0.69");
    press(panel, "Escape");
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(named("Coefficient of variation"));
  });

  it("gives the calculation, the limits and both references of the measures of DP and growth", async () => {
    screen.render(built);
    await settle();
    const section = (title: string): string[] => {
      const content: string[] = [];
      let next = all(".corpus-method h3").find((heading) => heading.textContent === title)?.nextElementSibling;
      for (; next && !next.matches("h3") && !next.querySelector("a"); next = next.nextElementSibling) {
        content.push(...next.matches("ul") ? words("li", next) : [next.textContent!]);
      }
      return content;
    };
    named("Method", figure("bands")).click();
    expect(section("Interpretation")[0]).toContain("It depends on frequency, because a rare word cannot occur in every text.");
    expect(section("Limitations")).toHaveLength(2);
    expect(section("References").map((reference) => reference.match(/\(\d{4}\)/)![0])).toEqual(["(2008)", "(2022)"]);

    named("Method", figure("growth")).click();
    expect(one(".corpus-method-first").textContent).toBe("Number of types found as more texts are read.");
    // Eight texts have no fitted curve, so there are no numbers of the corpus to give.
    expect(words(".corpus-method h3")).toEqual(["Symbols", "Calculation", "Interpretation", "Limitations", "References"]);
    expect(section("Limitations")).toEqual([
      "The curves do not estimate the number of types in a larger corpus.", "With fewer than ten texts, no curve is fitted.",
    ]);
    expect(section("References").map((reference) => reference.match(/\(\d{4}\)/)![0])).toEqual(["(1978)", "(2004)"]);

    named("Types").click();
    expect(section("Calculation")[0]).toContain("“The” and “the” are one type, as are “don't” and “don’t”.");
    expect(one(".corpus-method").querySelector(".katex-error")).toBeNull();
  });

  it("closes only after the point that is kept open", async () => {
    screen.render(built);
    await settle();
    named("Method", figure("coverage")).click();
    const plot = one("svg.corpus-plot", figure("coverage"));
    plot.focus();
    press(plot, "Enter");
    press(one(".corpus-method"), "Escape");
    expect(one(".corpus-tip", figure("coverage")).classList.contains("is-open")).toBe(false);
    expect(one(".corpus-method").hidden).toBe(false);
    press(one(".corpus-method"), "Escape");
    expect(one(".corpus-method").hidden).toBe(true);
  });
});

describe("the states of the analysis", () => {
  it("offer to build it, and to open Prepare", () => {
    screen.render({ ...built, overview: null, config: null });
    expect(one("h1").textContent).toBe("Analysis not built");
    named("Build analysis").click();
    named("Open Prepare").click();
    expect(actions.build).toHaveBeenCalledOnce();
    expect(actions.openPrepare).toHaveBeenCalledOnce();
    expect(ipc.queryVocabularyMap).not.toHaveBeenCalled();
  });

  it("tell what is being done and how much, and cancel it", () => {
    screen.render({ ...built, overview: null, config: null, building: true });
    expect(one("h1").textContent).toBe("Building the analysis");
    expect(one<HTMLProgressElement>("progress").hasAttribute("value")).toBe(false);
    const cancel = named("Cancel");
    screen.render({
      ...built, overview: null, config: null, building: true,
      progress: { filesTotal: 522, filesDone: 312, tokensSeen: 1204333, currentPhase: "tokenising" },
    });
    expect(named("Cancel")).toBe(cancel);
    expect(one('.corpus-unbuilt [role="status"]').textContent).toBe("Tokenising");
    expect(one(".corpus-unbuilt .corpus-lead").textContent).toBe("312 of 522 files, 1,204,333 tokens");
    expect(Number(one("progress").getAttribute("value"))).toBeCloseTo(312 / 522);
    cancel.click();
    expect(actions.build).toHaveBeenCalledOnce();
    expect(cancel.disabled).toBe(true);
  });

  it("keep the last analysis when the settings have changed", async () => {
    screen.render(built);
    await settle();
    const page = one(".corpus-hero");
    expect(one(".corpus-stale").hidden).toBe(true);
    screen.render({ ...built, stale: true });
    expect(one(".corpus-hero")).toBe(page);
    expect(one(".corpus-stale").hidden).toBe(false);
    expect(one(".corpus-stale p").textContent).toBe("Settings changed since the last build.");
    named("Rebuild analysis").click();
    expect(actions.build).toHaveBeenCalledOnce();
  });

  it("say why a build stopped", () => {
    screen.render({ ...built, overview: null, config: null, notice: "Analysis build failed: disk full" });
    expect(one('[role="alert"]').textContent).toBe("Analysis build failed: disk full");
    named("Build analysis");
  });

  it("say when the analysis has no tokens", async () => {
    screen.render({
      ...built,
      overview: {
        ...overview, totalTokens: 0, totalTypes: 0,
        frequencyConcentration: { ...overview.frequencyConcentration, exactTargetCrossings: [] },
      },
    });
    await settle();
    expect(root.textContent).toContain("The analysis has no tokens.");
    expect(one(".corpus-record")).toBeTruthy();
    expect(ipc.queryCorpusProfile).not.toHaveBeenCalled();
  });
});

describe("the answers of the core", () => {
  it("are asked for once in a build, with the settings of the build", async () => {
    for (let time = 0; time < 3; time += 1) screen.render({ ...built });
    await settle();
    screen.render({ ...built, stale: true });
    await settle();
    expect(ipc.queryVocabularyMap).toHaveBeenCalledExactlyOnceWith(10, config);
    expect(ipc.queryCorpusProfile).toHaveBeenCalledExactlyOnceWith(config);
    expect(ipc.queryDocumentGroups).toHaveBeenCalledExactlyOnceWith(config);
    expect(ipc.queryOverviewDistribution).toHaveBeenCalledOnce();
    expect(ipc.queryAnalysisDocuments).toHaveBeenCalledOnce();
  });

  it("are thrown away when a newer build has arrived first", async () => {
    let arriveLate: (profile: typeof knownAnswers.profile) => void = () => undefined;
    ipc.queryCorpusProfile.mockImplementationOnce(() => new Promise((resolve) => { arriveLate = resolve; }));
    screen.render(built);
    await settle();
    expect(figure("coverage").classList.contains("is-waiting")).toBe(true);
    screen.render({ ...built, overview: { ...overview } });
    await settle();
    const before = root.innerHTML;
    arriveLate({ ...knownAnswers.profile, documentLengths: [1, 2, 3] });
    await settle();
    expect(root.innerHTML).toBe(before);
    expect(measures("length")["Shortest, longest"]).toBe("100, 640");
  });

  it("fill the screen in parts, and one that fails leaves the others", async () => {
    ipc.queryCorpusProfile.mockRejectedValueOnce("out of memory");
    screen.render(built);
    expect(one(".corpus-totals").textContent).toContain("2,000 tokens");
    await settle();
    expect(one(".corpus-error", figure("coverage")).textContent).toBe("Could not be computed: out of memory");
    expect(all("rect", figure("lengths")).length).toBeGreaterThan(0);
    expect(all(".corpus-groups li")).toHaveLength(2);
  });

  it("leave the subcorpora out when there are fewer than two", async () => {
    ipc.queryDocumentGroups.mockResolvedValueOnce(knownAnswers.groups.slice(0, 1));
    screen.render(built);
    await settle();
    expect(one(".corpus-subcorpora").hidden).toBe(true);
  });
});
