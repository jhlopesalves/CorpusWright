/** The parts of the screen around the profile: subcorpora, the five small figures and the record. */
import type { CorpusOverview, DocumentGroup } from "../ipc";
import type { TextSize } from "./answers";
import { dispersionBars, textsHoldingHalf } from "./derived";
import { counted, percent, spread, texts, whole } from "./format";
import { button, html, svg } from "./markup";
import { textMark } from "../marks";
import { TOP_FOLDER, type PartId } from "./profile";

const WIDTH = 300;
const HEIGHT = 72;

const bar = (x: number, y: number, width: number, height: number, opacity = 1): SVGRectElement =>
  svg("rect", { x, y, width: Math.max(0.5, width), height: Math.max(0, height), "fill-opacity": opacity });

/** One row for each subcorpus, with one dot for each of its texts once their lengths are known. */
export function drawSubcorpora(
  groups: DocumentGroup[],
  sizes: TextSize[] | null,
  choose: (index: number) => void,
): HTMLElement {
  const byId = new Map(sizes?.map((size) => [size.id, size]));
  let shortest = Infinity;
  let longest = 1;
  for (const { tokens } of byId.values()) {
    shortest = Math.min(shortest, Math.max(1, tokens));
    longest = Math.max(longest, tokens);
  }
  const at = (tokens: number): string =>
    `${(Math.log(Math.max(tokens, 1) / shortest) / (Math.log(longest / shortest) || 1) * 100).toFixed(2)}%`;
  const ticks = [10, 100, 1000, 10000, 100000, 1000000].filter((tick) => tick >= shortest && tick <= longest);
  return html("div", { class: "corpus-groups" },
    html("ul", {}, ...groups.map((group, index) => html("li", {}, button("corpus-group", [
      html("b", {}, group.name ?? TOP_FOLDER),
      svg("svg", { "aria-hidden": "true" }, ...group.documentIds.flatMap((id) => {
        const size = byId.get(id);
        return size ? [textMark(at(size.tokens), 23 + (spread(size.path) - 0.5) * 32)] : [];
      })),
      html("small", {}, html("span", {}, texts(group.documentIds.length)), html("span", {}, counted(group.tokenCount, "token", "tokens"))),
    ], () => choose(index), { "data-group": index, "aria-pressed": "false" })))),
    html("div", { class: "corpus-groups-axis", "aria-hidden": "true" },
      svg("svg", {}, ...ticks.map((tick) => svg("text", { x: at(tick), y: 13, "text-anchor": "middle" }, whole(tick))))),
  );
}

/** Show which subcorpus is chosen. */
export function markSubcorpora(rows: HTMLElement, chosen: number | null): void {
  for (const row of rows.querySelectorAll<HTMLElement>("[data-group]")) {
    row.setAttribute("aria-pressed", String(row.dataset.group === String(chosen)));
  }
}

interface SmallFigure {
  id: PartId;
  title: string;
  marks: SVGElement[];
  /** The one number that the part is about. */
  line: string;
}

/** The five small figures. Two of them wait for an answer and are drawn without marks until then. */
export function drawSmallFigures(
  overview: CorpusOverview,
  ascendingLengths: readonly number[] | null,
  dispersions: readonly number[] | null,
  open: (part: PartId) => void,
): HTMLElement[] {
  const { dispersion, extractionQuality: quality, frequencyConcentration: frequency, lexicalSpectrum: lexical } = overview;
  const figures: SmallFigure[] = [
    {
      id: "quality",
      title: "Extraction quality",
      marks: qualityMarks((quality.numericOnlyShare ?? 0) + (quality.singleCharacterShare ?? 0)),
      line: quality.numericOnlyCount > 0 ? `${percent(quality.numericOnlyShare ?? 0)} numeric-only types` : "No numeric-only types",
    },
    {
      id: "length",
      title: "Text length",
      marks: ascendingLengths ? lengthMarks(ascendingLengths) : [],
      line: ascendingLengths
        ? halfOfTheTokens(ascendingLengths) : "",
    },
    {
      id: "vocabulary",
      title: "Vocabulary",
      marks: vocabularyMarks(lexical),
      line: `${percent(lexical.hapaxShare ?? 0)} of types occur once`,
    },
    {
      id: "frequency",
      title: "Frequency",
      marks: coverageMarks(frequency.cumulativeCoverage, overview.totalTypes),
      line: `${counted(frequency.exactTargetCrossings[0].firstRank, "type accounts", "types account")} for half of the tokens`,
    },
    {
      id: "dispersion",
      title: "Dispersion",
      marks: dispersions ? dispersionMarks(dispersions) : [],
      line: dispersion.medianDp === null ? "No type has ten or more occurrences" : `Median DP ${dispersion.medianDp.toFixed(2)}`,
    },
  ];
  return figures.map(({ id, title, marks, line }) => button("corpus-fact", [
    html("b", {}, title),
    svg("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: "none", "aria-hidden": "true" }, ...marks),
    html("span", {}, line),
  ], () => open(id), { "data-part": id }));
}

function halfOfTheTokens(lengths: readonly number[]): string {
  const longest = textsHoldingHalf(lengths);
  return `${whole(longest)} of ${texts(lengths.length)} ${longest === 1 ? "accounts" : "account"} for half of the tokens`;
}

const qualityMarks = (share: number): SVGElement[] => Array.from({ length: 200 }, (_, index) =>
  bar((index % 34) * 8.9, Math.floor(index / 34) * 12, 6.6, 9, index < Math.round(share * 200) ? 1 : 0.22));

function lengthMarks(ascending: readonly number[]): SVGElement[] {
  const half = textsHoldingHalf(ascending);
  const step = Math.max(1, Math.ceil(ascending.length / 100));
  const longest = ascending[ascending.length - 1];
  const shown = Array.from({ length: Math.ceil(ascending.length / step) }, (_, index) =>
    ascending[ascending.length - 1 - index * step]);
  return shown.map((length, index) => {
    const height = length / longest * HEIGHT;
    return bar(index / shown.length * WIDTH, HEIGHT - height, WIDTH / shown.length * 0.8, height, index * step < half ? 1 : 0.35);
  });
}

function vocabularyMarks(lexical: CorpusOverview["lexicalSpectrum"]): SVGElement[] {
  let x = 0;
  return [lexical.hapaxCount, lexical.disLegomenaCount, lexical.band3To9Count, lexical.band10plusCount]
    .map((count, index) => {
      const width = count / lexical.types * WIDTH;
      const mark = bar(x, 14, width - 2, 44, [1, 0.7, 0.45, 0.25][index]);
      x += width;
      return mark;
    });
}

function coverageMarks(coverage: Array<{ k: number; share: number }>, types: number): SVGElement[] {
  const end = Math.log(types) || 1;
  const points = [...coverage.map(({ k, share }) => [Math.log(k) / end * WIDTH, HEIGHT - share * HEIGHT]), [WIDTH, 0]];
  const line = points.map(([x, y]) => `L${x.toFixed(1)} ${y.toFixed(1)}`).join("");
  return [svg("path", { d: `M0 ${HEIGHT}${line}V${HEIGHT}Z` })];
}

function dispersionMarks(dispersions: readonly number[]): SVGElement[] {
  const bars = dispersionBars(dispersions);
  const most = Math.max(1, ...bars);
  return bars.map((count, index) => {
    const height = count / most * HEIGHT;
    return bar(index * 15, HEIGHT - height, 13, height);
  });
}

/** How the analysis was built, with nothing left out and no comment. */
export function drawRecord({ build, builtAt, population }: CorpusOverview): HTMLElement {
  const date = new Date(build.snapshotDate ?? builtAt);
  const { sourcesInProject, usingSourceTextFallback } = population;
  const count = (name: string, sources: number): [string, string] => [name, whole(sources)];
  const rows: Array<[string, string | null]> = [
    ["Built", Number.isNaN(date.getTime()) ? build.snapshotDate : date.toLocaleString("en-GB")],
    ...(sourcesInProject === null ? [] : [count("Sources in the project", sourcesInProject)]),
    count("Sources included", population.includedInAnalysis),
    count("Empty or failed extractions", population.emptyOrFailed),
    ...(usingSourceTextFallback > 0 ? [count("Sources using source-text fallback", usingSourceTextFallback)] : []),
    ["Input", build.inputSource],
    ["Tokenisation", build.tokenisation],
    ["Case", build.caseHandling],
    ["Numbers and punctuation", build.numberPunctuationHandling],
    ["Lemmatisation", build.lemmatisation],
    ["Configuration version", build.configVersion],
  ];
  return html("section", { class: "corpus-record" },
    html("h2", {}, "Analysis record"),
    html("dl", {}, ...rows.map(([name, value]) =>
      html("div", {}, html("dt", {}, name), html("dd", {}, value ?? "none")))));
}
