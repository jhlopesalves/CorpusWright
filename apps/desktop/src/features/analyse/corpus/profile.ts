/** The corpus profile: five parts, each with its finding, its measures, its figures and its lists. */
import type {
  CorpusOverview,
  CorpusProfile,
  DocumentGroup,
  MattrWitness,
  OverviewDistributionResult,
} from "../ipc";
import { inBrowser } from "../../../app/surface";
import { inTurns } from "../../../app/turns";
import type { OverviewGlossaryId } from "../overview/glossary";
import type { BuiltCorpus, TextSize } from "./answers";
import { lorenzCurve, predictedTypes } from "./derived";
import {
  drawBands,
  drawCoverage,
  drawDiversity,
  drawGrowth,
  drawLengths,
  drawLorenz,
  drawRange,
  drawRanks,
  drawSpectrum,
  type LengthView,
} from "./figures";
import { FigureView, type FigureHost } from "./figure-view";
import { dpPair, counted, fileName, percent, texts, whole } from "./format";
import { button, html } from "./markup";
import { TextsTable } from "./texts-table";

export type PartId = "quality" | "length" | "vocabulary" | "frequency" | "dispersion";

/** Name of a group of texts that lie outside every subfolder. */
export const TOP_FOLDER = "Top folder";

const NONE = "none";
const LENGTH_CAPTIONS: Record<LengthView, string> = {
  histogram: "Texts in intervals of equal width on the logarithmic scale.",
  cumulative: "Points mark the quartiles.",
  qq: "Reference line: normal distribution of the logarithm of text length.",
};

const orNone = (value: number | null, show: (value: number) => string): string => value === null ? NONE : show(value);

type ProfileType = CorpusProfile["widespreadTypes"]["items"][number];

interface ListedType {
  token: string;
  value: string;
}

export class ProfileView {
  readonly element = html("div", { class: "corpus-profile-body" });
  readonly #overview: CorpusOverview;
  readonly #host: FigureHost;
  readonly #corpus: BuiltCorpus;
  readonly #figures = new Map<string, FigureView>();
  readonly #lists = new Map<keyof CorpusProfile, HTMLElement>();
  readonly #tables: TextsTable[] = [];
  readonly #lengthSpan = html("dd", {}, NONE);
  readonly #subcorpora = new Map<number, string>();
  readonly #sourcePaths = new Map<number, string>();
  #profile: CorpusProfile | null = null;
  #lengths: OverviewDistributionResult | null = null;
  #lengthView: LengthView = "histogram";
  #growthLogarithmic = false;
  #rankFit = false;
  #growthFit = false;

  constructor(corpus: BuiltCorpus, host: FigureHost) {
    this.#corpus = corpus;
    this.#overview = corpus.overview;
    this.#host = host;
    this.element.append(
      this.#quality(), this.#length(), this.#vocabulary(), this.#frequency(), this.#dispersion(),
    );
  }

  get figures(): FigureView[] {
    return [...this.#figures.values()];
  }

  draw(again = false): void {
    for (const figure of this.#figures.values()) figure.draw(again);
  }

  receiveProfile(profile: CorpusProfile): void {
    this.#profile = profile;
    const lengths = profile.documentLengths;
    this.#lengthSpan.textContent = `${whole(lengths[0])}, ${whole(lengths[lengths.length - 1])}`;
    this.#fillList("numericOnlyTypes", profile.numericOnlyTypes.items.map(byFrequency),
      profile.numericOnlyTypes.totalCount === 0
        ? "None in this corpus."
        : `In descending order of frequency. Possible sources: page numbers, table cells, references and numerals in running text.${listed(profile.numericOnlyTypes)}`);
    this.#fillList("singleCharacterTypes", profile.singleCharacterTypes.items.map(byFrequency),
      profile.singleCharacterTypes.totalCount === 0
        ? "None in this corpus."
        : `In descending order of frequency, digits omitted. Unexpected letters may indicate words split during extraction.${listed(profile.singleCharacterTypes)}`);
    const minimum = whole(this.#overview.dispersion.plane?.loudButLocalMinFrequency ?? 1000);
    const concentrated = profile.frequentConcentratedTypes;
    const card = this.#lists.get("frequentConcentratedTypes")!;
    card.append(html("p", {}, concentrated.items.length === 0
      ? `No types with at least ${minimum} occurrences and DP above its random mean.`
      : `The ${concentrated.items.length === 1 ? "type with the largest positive difference" : `${counted(concentrated.items.length, "type", "types")} with the largest positive differences`} between DP and its random mean, among types with at least ${minimum} occurrences.`));
    if (concentrated.items.length) {
      const table = html("table", { class: "corpus-concentration-table" },
        html("thead", {}, html("tr", {}, ...["Type", "Occurrences", "DP", "Random DP"].map(label => html("th", { scope: "col" }, label)))),
        html("tbody", {}, ...concentrated.items.map(term => html("tr", {},
          html("td", {}, button("corpus-link", term.token, () => this.#host.openWord(term.token))),
          html("td", {}, whole(term.frequency)), html("td", {}, term.dispersion.toFixed(2)),
          html("td", {}, term.randomDp === null ? "" : term.randomDp.toFixed(2))))));
      card.append(html("div", { class: "corpus-concentration-scroll" }, table));
    }
    this.#fillList("widespreadTypes", profile.widespreadTypes.items.map(byDispersion),
      profile.widespreadTypes.totalCount === 0
        ? "None in this corpus."
        : `${counted(profile.widespreadTypes.totalCount, "type", "types")}, with DP and its random mean in parentheses.${listed(profile.widespreadTypes)}`);
    const drawn = ["lorenz", "spectrum", "zipf", "coverage", "bands"].map((id) => () => this.#figures.get(id)?.draw(true));
    if (inBrowser()) inTurns(drawn);
    else for (const draw of drawn) draw();
  }

  receiveLengths(lengths: OverviewDistributionResult): void {
    this.#lengths = lengths;
    this.#figures.get("lengths")?.draw(true);
  }

  receiveGroups(groups: DocumentGroup[]): void {
    for (const group of groups) {
      for (const id of group.documentIds) this.#subcorpora.set(id, group.name ?? TOP_FOLDER);
    }
    for (const table of this.#tables) table.refresh();
  }

  receiveSizes(sizes: TextSize[]): void {
    for (const { id, sourcePath } of sizes) this.#sourcePaths.set(id, sourcePath);
    for (const table of this.#tables) table.refresh();
  }

  failProfile(message: string): void {
    for (const id of ["lorenz", "spectrum", "zipf", "coverage", "bands"]) this.#figures.get(id)?.fail(message);
    for (const list of this.#lists.values()) list.append(html("p", { class: "corpus-error", role: "alert" }, message));
  }

  failLengths(message: string): void {
    this.#figures.get("lengths")?.fail(message);
  }

  part(id: PartId): HTMLElement {
    return this.element.querySelector<HTMLElement>(`[data-part="${id}"]`)!;
  }

  /* The five parts. */

  #quality(): HTMLElement {
    const { extractionQuality: quality, population } = this.#overview;
    const failed = population.emptyOrFailed > 0
      ? `${texts(population.emptyOrFailed)} empty or failed in extraction.`
      : "No empty or failed texts.";
    const numeric = quality.numericOnlyCount > 0
      ? `Numeric-only forms are ${percent(quality.numericOnlyShare ?? 0)} of types`
      : "Numeric-only forms are absent";
    return this.#part("quality", "Extraction quality",
      `${failed} ${numeric} and single-character forms are ${percent(quality.singleCharacterShare ?? 0)}.`, [
        this.#measure("Texts analysed",
          `${whole(population.includedInAnalysis)} of ${whole(population.sourcesInProject ?? population.includedInAnalysis)}`,
          "documentUnit"),
        this.#measure("Empty or failed", whole(population.emptyOrFailed)),
        this.#measure("With warnings", population.sourcesWithWarnings === null ? "Not available" : whole(population.sourcesWithWarnings)),
        this.#measure("Numeric-only types", whole(quality.numericOnlyCount)),
        this.#measure("Single-character types", whole(quality.singleCharacterCount ?? 0)),
      ], [
        this.#list("numericOnlyTypes", "Numeric-only types"),
        this.#list("singleCharacterTypes", "Single-character types"),
      ]);
  }

  #length(): HTMLElement {
    const { balance, documentCount, totalTokens } = this.#overview;
    return this.#part("length", "Text length",
      `The longest text accounts for ${percent(balance.largestShare ?? 0)} of the tokens and the three longest for ${percent(balance.top3Share ?? 0)}. Effective number of texts: ${orNone(balance.effectiveDocuments, (value) => value.toFixed(1))} of ${whole(documentCount)}.`, [
        this.#measure("Tokens", whole(totalTokens), "token"),
        this.#measure("Median length", orNone(balance.medianTokens, whole)),
        html("div", {}, html("dt", {}, "Shortest, longest"), this.#lengthSpan),
        this.#measure("Effective texts", orNone(balance.effectiveDocuments, (value) => value.toFixed(1)), "effectiveDocuments"),
        this.#measure("Gini", orNone(balance.gini, (value) => value.toFixed(2)), "giniCoefficient"),
        this.#measure("Coefficient of variation", orNone(balance.coefficientOfVariation, (value) => value.toFixed(2)), "coefficientOfVariation"),
      ], [
        this.#figure({
          id: "lengths",
          title: "Distribution of text length",
          term: "distributionDiagnostics",
          caption: () => LENGTH_CAPTIONS[this.#lengthView],
          tools: [this.#choice("lengths",
            [["histogram", "Histogram"], ["cumulative", "Cumulative"], ["qq", "Q–Q"]], this.#lengthView,
            (view) => { this.#lengthView = view; })],
          table: this.#table("documentLength", "lengths", "Distribution of text length"),
          draw: (size, chosen) => this.#lengths && drawLengths(this.#lengths, this.#lengthView, size, chosen),
        }),
        this.#figure({
          id: "lorenz",
          title: "Concentration of tokens",
          term: "giniCoefficient",
          caption: () => "Lorenz curve. The Gini coefficient is twice the shaded area.",
          draw: (size) => this.#profile
            && drawLorenz(lorenzCurve(this.#profile.documentLengths), this.#profile.documentLengths, size),
        }),
      ]);
  }

  #vocabulary(): HTMLElement {
    const { lexicalSpectrum: lexical, totalTokens, totalTypes, vocabularyGrowth: growth } = this.#overview;
    const predicted = predictedTypes(growth, totalTokens);
    const growthCaption = "Types found as the texts are read. Thick line: mean of all orders of the texts. Thin line: order of the files.";
    const fitCaption = predicted === null ? "" : ` Dashed line: fitted curve, with ${counted(Math.round(predicted), "type", "types")} at the end of the corpus, against ${whole(totalTypes)} observed.`;
    const diversity = lexical.mattrDistribution;
    const excluded = lexical.mattrDocsExcluded > 0
      ? `; ${counted(lexical.mattrDocsExcluded, "shorter text is", "shorter texts are")} excluded` : "";
    return this.#part("vocabulary", "Vocabulary",
      `${counted(lexical.hapaxCount, "type occurs", "types occur")} once (${percent(lexical.hapaxShare ?? 0)}) and ${whole(lexical.band10plusCount)} occur ten times or more (${percent(lexical.band10plusShare ?? 0)}).`, [
        this.#measure("Types", whole(totalTypes), "type"),
        this.#measure("Hapaxes", whole(lexical.hapaxCount), "hapax"),
        this.#measure("Dis legomena", whole(lexical.disLegomenaCount), "disLegomena"),
        this.#measure("Median MATTR", orNone(lexical.mattrMedian, (value) => value.toFixed(2)), "mattr"),
        this.#measure("Median MTLD", orNone(lexical.mtldMedian, (value) => value.toFixed(1)), "mtld"),
      ], [
        this.#figure({
          id: "spectrum",
          title: "Frequency spectrum",
          term: "exactLexicalSpectrum",
          caption: () => "One point per observed frequency.",
          draw: (size) => this.#profile && drawSpectrum(this.#profile.frequencySpectrum, size),
        }),
        this.#figure({
          id: "growth",
          title: "Vocabulary growth",
          term: "heapsFit",
          caption: () => this.#growthFit ? growthCaption + fitCaption : growthCaption,
          tools: [
            this.#choice("growth", [["linear", "Linear"], ["log", "Logarithmic"]], "linear",
              (view) => { this.#growthLogarithmic = view === "log"; }),
            ...(predicted === null ? [] : [this.#fitSwitch("growth", "Fitted curve", (on) => { this.#growthFit = on; })]),
          ],
          draw: (size) => drawGrowth(growth, this.#growthLogarithmic, this.#growthFit, size),
        }),
        ...(diversity ? [
          this.#figure({
            id: "mattr",
            title: "Lexical diversity by text",
            term: "mattr",
            caption: () => `${texts(lexical.mattrDocsUsed)} of ${whole(lexical.mattrWindow)} tokens or more${excluded}.`,
            table: this.#table("mattr", "mattr", "Lexical diversity by text"),
            draw: (size, chosen) => drawDiversity(lexical, size, chosen),
          }),
          html("div", { class: "corpus-pair" },
            extremes("Lowest MATTR", diversity.lowWitnesses),
            extremes("Highest MATTR", diversity.highWitnesses)),
        ] : []),
      ]);
  }

  #frequency(): HTMLElement {
    const { frequencyConcentration: frequency, rankFrequency } = this.#overview;
    const half = frequency.exactTargetCrossings[0];
    const share = (value: number | null): string => orNone(value, percent);
    return this.#part("frequency", "Frequency",
      half.firstRank === 1
        ? "The most frequent type accounts for half of the tokens."
        : `The ${whole(half.firstRank)} most frequent types account for half of the tokens.`, [
        this.#measure("Top 10 types", share(frequency.top10Coverage), "topNCoverage"),
        this.#measure("Top 100 types", share(frequency.top100Coverage), "topNCoverage"),
        this.#measure("Top 1,000 types", share(frequency.top1000Coverage), "topNCoverage"),
        this.#measure("Entropy", orNone(frequency.shannonEntropyBits, (value) => `${value.toFixed(2)} bits`), "shannonEntropy"),
        this.#measure("Normalised entropy", orNone(frequency.evennessJ, (value) => value.toFixed(2)), "normalisedEntropy"),
        this.#measure("Equivalent vocabulary", orNone(frequency.effectiveVocabularyEntropy, whole), "effectiveVocabulary"),
      ], [
        this.#figure({
          id: "zipf",
          title: "Rank and frequency",
          term: "zipfFit",
          caption: () => "All types in descending order of frequency. The steps in the tail correspond to types of equal frequency.",
          tools: [this.#fitSwitch("zipf", "Fitted line", (on) => { this.#rankFit = on; })],
          draw: (size) => this.#profile
            && drawRanks(this.#profile.coverageCurve, rankFrequency, this.#rankFit, size),
        }),
        this.#figure({
          id: "coverage",
          title: "Coverage",
          term: "topNCoverage",
          caption: () => "Cumulative share of tokens accounted for by the most frequent types.",
          draw: (size) => this.#profile
            && drawCoverage(this.#profile.coverageCurve, frequency.exactTargetCrossings, size),
        }),
      ]);
  }

  #dispersion(): HTMLElement {
    const { dispersion, documentCount } = this.#overview;
    return this.#part("dispersion", "Dispersion",
      dispersion.medianDp === null
        ? "No type has ten or more occurrences."
        : `Types with ten or more occurrences: median DP ${dispersion.medianDp.toFixed(2)}, against ${orNone(dispersion.medianRandomDp, (value) => value.toFixed(2))} for random placement.`, [
        this.#measure("Median DP", orNone(dispersion.medianDp, (value) => value.toFixed(2)), "griesDp"),
        this.#measure("In one text only", percent(dispersion.dfIn1Share ?? 0), "documentFrequencySpectrum"),
        this.#measure("In at least half of the texts", whole(dispersion.dfAtLeast50pctCount), "documentFrequencySpectrum"),
        this.#measure("In every text", whole(dispersion.dfInAllCount), "documentFrequencySpectrum"),
      ], [
        ...(dispersion.medianDp === null ? [] : [this.#figure({
          id: "bands",
          title: "DP by frequency",
          term: "griesDp",
          caption: () => "Ring: median. Thick bar: interquartile range. Thin line: 5th to 95th percentile. Vertical mark: median for random placement.",
          draw: (size) => this.#profile && drawBands(this.#profile.dispersionBands, size),
        })]),
        this.#figure({
          id: "range",
          title: "Number of texts",
          term: "documentFrequencySpectrum",
          caption: () => "Number of texts in which each type occurs.",
          draw: (size) => drawRange(dispersion.profileBuckets, documentCount, size),
        }),
        this.#list("frequentConcentratedTypes", "Frequent and concentrated"),
        this.#list("widespreadTypes", "In at least 90% of texts"),
      ]);
  }

  /* What they are made of. */

  #part(id: PartId, title: string, finding: string, measures: HTMLElement[], content: HTMLElement[]): HTMLElement {
    return html("section", { class: "corpus-part", "data-part": id },
      html("h3", { tabindex: -1 }, title),
      html("p", { class: "corpus-finding" }, finding),
      html("dl", {}, ...measures),
      html("div", { class: "corpus-figures" }, ...content));
  }

  #measure(name: string, value: string, term?: OverviewGlossaryId): HTMLElement {
    const label = term
      ? button("corpus-term", name, () => this.#host.openMethod(term, label as HTMLElement),
        { "data-term": term, "aria-expanded": "false" })
      : name;
    return html("div", {}, html("dt", {}, label), html("dd", {}, value));
  }

  #figure(options: ConstructorParameters<typeof FigureView>[0]): HTMLElement {
    const figure = new FigureView(options, this.#host).wait();
    this.#figures.set(options.id, figure);
    return figure.element;
  }

  #table(metric: "documentLength" | "mattr", figure: string, title: string): TextsTable {
    const table = new TextsTable({
      metric,
      title,
      page: (query) => this.#corpus.page(query),
      subcorpus: (id) => this.#subcorpora.get(id) ?? null,
      hasSubcorpora: () => this.#subcorpora.size > 0,
      sourcePath: (id) => this.#sourcePaths.get(id) ?? null,
      open: (sourcePath) => this.#host.openText(sourcePath),
      onClear: () => this.#figures.get(figure)?.clearInterval(),
    });
    this.#tables.push(table);
    return table;
  }

  #choice<View extends string>(
    figure: string,
    views: Array<[View, string]>,
    current: View,
    choose: (view: View) => void,
  ): HTMLElement {
    const group = html("span", { class: "corpus-choice", role: "group", "aria-label": "View" });
    for (const [view, label] of views) {
      const control = button("corpus-choice-item", label, () => {
        choose(view);
        for (const other of group.children) other.setAttribute("aria-pressed", String(other === control));
        this.#figures.get(figure)?.changeView();
      }, { "aria-pressed": String(view === current) });
      group.append(control);
    }
    return group;
  }

  #fitSwitch(figure: string, label: string, choose: (on: boolean) => void): HTMLElement {
    const input = html("input", { type: "checkbox" });
    input.addEventListener("change", () => {
      choose(input.checked);
      this.#figures.get(figure)?.draw(true);
    });
    return html("label", { class: "corpus-check" }, input, label);
  }

  #list(name: keyof CorpusProfile, title: string): HTMLElement {
    const list = html("div", { class: "corpus-list" }, html("h4", {}, title));
    this.#lists.set(name, list);
    return list;
  }

  #fillList(name: keyof CorpusProfile, words: ListedType[], note: string): void {
    this.#lists.get(name)!.append(
      html("p", {}, note),
      ...(words.length === 0 ? [] : [html("p", { class: "corpus-words" }, ...words.map(({ token, value }) =>
        button("corpus-word", [token, html("small", {}, value)], () => this.#host.openWord(token),
          { "aria-label": `Search for ${token}, ${value}` })))]),
    );
  }
}

/** What the note of a list adds when it has more types than it shows. */
const listed = ({ items, totalCount }: CorpusProfile["widespreadTypes"]): string =>
  totalCount > items.length ? ` The first ${whole(items.length)} are listed.` : "";

const byFrequency = (type: ProfileType): ListedType => ({ token: type.token, value: whole(type.frequency) });
const byDispersion = (type: ProfileType): ListedType => ({ token: type.token, value: dpPair(type.dispersion, type.randomDp) });

function extremes(title: string, witnesses: MattrWitness[]): HTMLElement {
  return html("div", { class: "corpus-list" },
    html("h4", {}, title),
    html("ol", {}, ...witnesses.map((witness) => html("li", {},
      html("span", { title: witness.name }, fileName(witness.name)), html("b", {}, witness.mattr.toFixed(2))))));
}
