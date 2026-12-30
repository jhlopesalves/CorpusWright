import { SITE } from "../../../shared/site";
/** The Method panel: a formula, the same formula with the numbers of this corpus, and how to read it. */
import katex from "katex";
import "katex/dist/katex.min.css";

import type { CorpusOverview } from "../ipc";
import { overviewGlossary, type OverviewGlossaryEntry, type OverviewGlossaryId } from "../overview/glossary";
import { lengthMoments, maximumDispersion, maximumEntropy, naturalLogarithm } from "./derived";
import { percent, whole } from "./format";
import { button, html, svg } from "./markup";

const DOCUMENTATION = SITE + "concepts/overview.html";

const TITLES: Partial<Record<OverviewGlossaryId, string>> = {
  griesDp: "Deviation of proportions (DP)",
  documentUnit: "Text",
  effectiveDocuments: "Effective number of texts",
  distributionDiagnostics: "Histogram, cumulative and Q–Q",
  exactLexicalSpectrum: "Frequency spectrum",
  zipfFit: "Rank and frequency",
  heapsFit: "Vocabulary growth",
  topNCoverage: "Coverage",
  effectiveVocabulary: "Equivalent vocabulary",
  documentFrequencySpectrum: "Number of texts",
};

const SHANNON = "Shannon, C. E. (1948). A mathematical theory of communication. Bell System Technical Journal, 27.";

const REFERENCES: Partial<Record<OverviewGlossaryId, string | string[]>> = {
  griesDp: [
    "Gries, S. Th. (2008). Dispersions and adjusted frequencies in corpora. International Journal of Corpus Linguistics, 13(4), 403–437.",
    "Gries, S. Th. (2022). What do (most of) our dispersion measures measure (most)? Dispersion? Journal of Second Language Studies, 5(2), 171–205.",
  ],
  mattr: "Covington, M. A., and McFall, J. D. (2010). Cutting the Gordian knot: the moving-average type-token ratio (MATTR). Journal of Quantitative Linguistics, 17(2), 94–100.",
  mtld: "McCarthy, P. M., and Jarvis, S. (2010). MTLD, vocd-D, and HD-D: a validation study of sophisticated approaches to lexical diversity assessment. Behavior Research Methods, 42(2), 381–392.",
  zipfFit: "Zipf, G. K. (1949). Human Behavior and the Principle of Least Effort. Addison-Wesley.",
  heapsFit: [
    "Heaps, H. S. (1978). Information Retrieval: Computational and Theoretical Aspects. Academic Press.",
    "Colwell, R. K., Mao, C. X., & Chang, J. (2004). Interpolating, extrapolating, and comparing incidence-based species accumulation curves. Ecology, 85(10), 2717–2727.",
  ],
  shannonEntropy: SHANNON,
  normalisedEntropy: SHANNON,
  effectiveVocabulary: "Hill, M. O. (1973). Diversity and evenness: a unifying notation and its consequences. Ecology, 54(2), 427–432.",
};

/** The part of the documentation that covers each entry. */
const CHAPTERS: Record<string, OverviewGlossaryId[]> = {
  "dispersion-how-evenly-a-word-is-spread": ["griesDp", "documentFrequencySpectrum"],
  "lexical-diversity-past-the-type-token-ratio": ["mattr", "mtld"],
  "the-frequency-distribution-zipfs-law": ["zipfFit", "topNCoverage"],
  "vocabulary-growth-heaps-law": ["heapsFit"],
  "entropy-shannon-and-normalised": ["shannonEntropy", "normalisedEntropy", "effectiveVocabulary"],
  "vocabulary-structure-hapax-legomena-and-dislegomena": ["hapax", "disLegomena", "exactLexicalSpectrum"],
  "tokens-and-types-why-the-definition-comes-first": ["token", "type"],
  "document-size-concentration": ["documentUnit", "giniCoefficient", "coefficientOfVariation", "effectiveDocuments"],
};

const documentationPart = (term: OverviewGlossaryId): string =>
  Object.entries(CHAPTERS).find(([, terms]) => terms.includes(term))?.[0] ?? "reading-the-overview";

/* The formulas with the numbers of the corpus. */

const count = (value: number): string => whole(value).replace(/,/g, "{,}");
const share = (value: number | null, digits = 1): string => percent(value ?? 0, digits).replace("%", "\\%");
/** A word of the corpus inside a formula. */
const word = (token: string): string => `\\textit{${token.replace(/[\\{}$&#^_~%]/g, (character) =>
  character === "\\" ? "\\textbackslash{}" : character === "^" || character === "~" ? `\\${character}{}` : `\\${character}`)}}`;

export function ownFormulas(
  term: OverviewGlossaryId,
  overview: CorpusOverview,
  ascendingLengths: readonly number[] | null,
): string[] {
  const {
    balance, dispersion, documentCount, frequencyConcentration: frequency, lexicalSpectrum: lexical,
    rankFrequency: rank, totalTokens, totalTypes, vocabularyGrowth: growth,
  } = overview;
  const entropy = frequency.shannonEntropyBits;
  const top = dispersion.roster[0];
  const moments = ascendingLengths?.length ? lengthMoments(ascendingLengths) : null;
  switch (term) {
    case "token": return [`N=${count(totalTokens)},\\quad D=${count(documentCount)}`];
    case "type": return [`V=${count(totalTypes)}`];
    case "documentUnit": return balance.maximumTokens === null ? []
      : [`s_{\\mathrm{max}}=\\frac{${count(balance.maximumTokens)}}{${count(totalTokens)}}=${share(balance.largestShare, 2)}`];
    case "giniCoefficient": return balance.gini === null ? [] : [`G=${balance.gini.toFixed(3)}`];
    case "coefficientOfVariation": return moments && balance.coefficientOfVariation !== null
      ? [`\\mathrm{CV}=\\frac{${count(moments.deviation)}}{${count(moments.mean)}}=${balance.coefficientOfVariation.toFixed(2)}`]
      : [];
    case "effectiveDocuments": return moments && balance.effectiveDocuments !== null
      ? [`D_{\\mathrm{eff}}=\\frac{1}{${moments.squaredShares.toFixed(5)}}=${balance.effectiveDocuments.toFixed(1)}`]
      : [];
    case "hapax":
      return [`\\frac{V(1)}{V}=\\frac{${count(lexical.hapaxCount)}}{${count(totalTypes)}}=${share(lexical.hapaxShare)}`];
    case "disLegomena":
      return [`\\frac{V(2)}{V}=\\frac{${count(lexical.disLegomenaCount)}}{${count(totalTypes)}}=${share(lexical.disLegomenaShare)}`];
    case "exactLexicalSpectrum":
      return [`V(1)=${count(lexical.hapaxCount)},\\quad V(2)=${count(lexical.disLegomenaCount)}`];
    case "mattr": return lexical.mattrMedian === null ? []
      : [`\\text{Median of }${count(lexical.mattrDocsUsed)}\\text{ texts: }${lexical.mattrMedian.toFixed(3)}`];
    case "mtld": return lexical.mtldMedian === null ? []
      : [`\\text{Median of }${count(lexical.mtldDocsUsed)}\\text{ texts: }${lexical.mtldMedian.toFixed(1)}`];
    case "heapsFit": return growth.heapsK === null || growth.heapsBeta === null || growth.rSquared === null ? []
      : [`V\\approx ${growth.heapsK.toFixed(2)}\\,N^{${growth.heapsBeta.toFixed(3)}},\\quad R^2=${growth.rSquared.toFixed(3)}`];
    case "zipfFit":
      return rank.zipfCoefficient === null || rank.zipfExponent === null || rank.rSquared === null
        || rank.fittedRankStart === null || rank.fittedRankEnd === null ? [] : [
          `\\ln f(r)=${naturalLogarithm(rank.zipfCoefficient).toFixed(2)}-${rank.zipfExponent.toFixed(2)}\\ln r`,
          `R^2=${rank.rSquared.toFixed(3)},\\quad ${count(rank.fittedRankStart)}\\le r\\le ${count(rank.fittedRankEnd)}`,
        ];
    case "topNCoverage": {
      const crossing = frequency.exactTargetCrossings[0];
      return crossing ? [`C_{${count(crossing.firstRank)}}=${share(crossing.actualCumulativeShare)}`] : [];
    }
    case "shannonEntropy": return entropy === null ? []
      : [`H=${entropy.toFixed(2)}\\text{ bits},\\quad \\log_2 V=${maximumEntropy(totalTypes).toFixed(2)}`];
    case "normalisedEntropy": return entropy === null || frequency.evennessJ === null ? []
      : [`H_{\\mathrm{norm}}=\\frac{${entropy.toFixed(2)}}{${maximumEntropy(totalTypes).toFixed(2)}}=${frequency.evennessJ.toFixed(2)}`];
    case "effectiveVocabulary": return entropy === null || frequency.effectiveVocabularyEntropy === null ? []
      : [`V_{\\mathrm{eff}}=2^{${entropy.toFixed(2)}}\\approx ${count(frequency.effectiveVocabularyEntropy)}`];
    case "griesDp": return top && balance.minimumTokens !== null ? [
      `\\mathrm{DP}(${word(top.token)})=${top.dp.toFixed(2)}`,
      `\\mathrm{DP}_{\\mathrm{max}}=1-\\frac{${count(balance.minimumTokens)}}{${count(totalTokens)}}=${maximumDispersion(balance.minimumTokens, totalTokens).toFixed(5)}`,
    ] : [];
    case "documentFrequencySpectrum": return top
      ? [`\\mathrm{df}(${word(top.token)})=${count(top.documentFrequency)}\\text{ of }${count(documentCount)}`]
      : [];
    default: return [];
  }
}

function formula(latex: string, display: boolean): HTMLElement {
  const element = html(display ? "div" : "span");
  katex.render(latex, element, { displayMode: display, throwOnError: false });
  return element;
}

const section = (title: string, ...content: Node[]): Node[] => [html("h3", {}, title), ...content];

export class MethodPanel {
  readonly element = html("aside", { class: "corpus-method", "aria-label": "Method", hidden: true });
  readonly #close: () => void;
  #term: OverviewGlossaryId | null = null;

  constructor(close: () => void) {
    this.#close = close;
  }

  get term(): OverviewGlossaryId | null {
    return this.#term;
  }

  show(term: OverviewGlossaryId, overview: CorpusOverview, ascendingLengths: readonly number[] | null): void {
    const again = this.#term === term;
    const scroll = again ? this.element.querySelector("article")?.scrollTop ?? 0 : 0;
    this.#term = term;
    const entry: OverviewGlossaryEntry = overviewGlossary[term];
    const own = ownFormulas(term, overview, ascendingLengths);
    const references = [REFERENCES[term] ?? []].flat();
    const article = html("article", { tabindex: 0, "aria-label": "Method" },
      html("p", { class: "corpus-method-first" }, entry.explanation),
      html("div", { class: "corpus-formula" }, formula(entry.latex, true)),
      ...(own.length > 0
        ? section("In this corpus", html("div", { class: "corpus-formula is-own" }, ...own.map((line) => formula(line, true))))
        : []),
      ...(entry.symbols
        ? section("Symbols", html("dl", {}, ...entry.symbols.flatMap(({ sym, def }) =>
          [html("dt", {}, formula(sym, false)), html("dd", {}, def)])))
        : []),
      ...(entry.detail ? section("Calculation", html("p", {}, entry.detail)) : []),
      ...(entry.interpretation ? section("Interpretation", html("p", {}, entry.interpretation)) : []),
      ...(entry.limitations
        ? section("Limitations", html("ul", {}, ...entry.limitations.map((limit) => html("li", {}, limit))))
        : []),
      ...(references.length > 0
        ? section(references.length > 1 ? "References" : "Reference", ...references.map((reference) => html("p", {}, reference)))
        : []),
      html("p", {}, html("a", {
        class: "corpus-link", href: `${DOCUMENTATION}#${documentationPart(term)}`, target: "_blank", rel: "noopener",
      }, "Documentation")),
    );
    const cross = svg("svg", { viewBox: "0 0 18 18", "aria-hidden": "true" }, svg("path", { d: "M4 4l10 10M14 4L4 14" }));
    this.element.replaceChildren(
      html("header", {},
        html("h2", { tabindex: -1 }, TITLES[term] ?? entry.label),
        button("corpus-close", cross, this.#close, { "aria-label": "Close method" })),
      article,
    );
    this.element.hidden = false;
    article.scrollTop = scroll;
  }

  focus(): void {
    this.element.querySelector("h2")?.focus({ preventScroll: true });
  }

  hide(): void {
    this.#term = null;
    this.element.hidden = true;
  }
}
