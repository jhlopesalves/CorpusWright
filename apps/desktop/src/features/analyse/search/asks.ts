/** What a search asks the core. Every answer belongs to one query, its case and its texts. */
import {
  expandConcordanceContext,
  queryConcordanceCollocations,
  queryConcordanceProfile,
  queryFrequencyList,
  searchConcordance,
  type ConcordanceCollocationDirection,
  type ConcordanceCollocationMeasure,
  type ConcordanceCollocationResult,
  type ConcordanceCollocationSortKey,
  type ConcordanceExpansionResult,
  type ConcordanceProfile,
  type ConcordanceResult,
  type ConcordanceRow,
  type ConcordanceSortKey,
  type FrequencyTermItem,
  type SortDirection,
} from "../ipc";
import type { Scope } from "../scope/choice";
import type { Build } from "../words/lists";

export interface SearchQuestion {
  query: string;
  caseSensitive: boolean;
  scope: Scope;
}

/** A position that orders the lines. */
export type LineKey = Exclude<ConcordanceSortKey, "filePosition">;

export type Side = ConcordanceCollocationDirection;

/** Only the lines that have a word within so many tokens of the query. */
export interface LineFilter {
  word: string;
  side: Side;
  window: number;
  /** Whether the word was chosen as a neighbour of the query or as a collocate. */
  as: "neighbour" | "collocate";
}

export type Measure = ConcordanceCollocationMeasure;

export interface CollocateSettings {
  span: number;
  side: Side;
  minimumNear: number;
  minimumFrequency: number;
  hideStopwords: boolean;
}

export interface CollocateOrder {
  measure: Measure;
  by: ConcordanceCollocationSortKey;
  direction: SortDirection;
}

/** The most tokens that a line has on each side. */
export const LINE_CONTEXT = 20;
export const LINES_PER_PAGE = 100;
export const MOST_COLLOCATES = 2000;
/** The strip is cut into so many intervals, shared by the subcorpora. */
const STRIP_INTERVALS = 2000;
const READING_CONTEXT = 260;
const SUGGESTIONS = 7;

export class SearchAnswers {
  readonly question: SearchQuestion;
  readonly #build: Build;

  constructor(question: SearchQuestion, build: Build) {
    this.question = question;
    this.#build = build;
  }

  lines(keys: readonly LineKey[], filter: LineFilter | null, offset: number, limit = LINES_PER_PAGE): Promise<ConcordanceResult> {
    const { query, caseSensitive, scope: { selection } } = this.question;
    const { config, corpusVersion, ask } = this.#build;
    return ask(() => searchConcordance({
      selection,
      query,
      caseSensitive,
      contextFilter: filter?.word ?? null,
      contextFilterDirection: filter?.side ?? "both",
      contextFilterWindowTokens: filter?.window ?? null,
      sortKeys: keys.length === 0 ? ["filePosition"] : [...keys],
      windowTokens: LINE_CONTEXT,
      offset,
      limit,
      includeRows: true,
      distributionOffset: 0,
      distributionLimit: 1,
      includeDistribution: false,
    }, corpusVersion, config));
  }

  profile(): Promise<ConcordanceProfile> {
    const { query, caseSensitive, scope: { selection } } = this.question;
    const { config, corpusVersion, ask } = this.#build;
    return ask(() => queryConcordanceProfile({
      selection, query, caseSensitive, intervals: STRIP_INTERVALS,
    }, corpusVersion, config));
  }

  collocates(settings: CollocateSettings, order: CollocateOrder, limit = MOST_COLLOCATES): Promise<ConcordanceCollocationResult> {
    const { query, caseSensitive, scope: { selection } } = this.question;
    const { config, corpusVersion, language, ask } = this.#build;
    return ask(() => queryConcordanceCollocations({
      selection,
      query,
      caseSensitive,
      language,
      span: settings.span,
      direction: settings.side,
      minCooccurrence: settings.minimumNear,
      minCollocateFrequency: settings.minimumFrequency,
      hideStopwords: settings.hideStopwords,
      sortMeasure: order.measure,
      sortKey: order.by,
      sortDirection: order.direction,
      limit,
    }, corpusVersion, config));
  }

  /** The text around an occurrence. */
  read({ documentIndex, tokenIndex, nodeTokenLength }: ConcordanceRow): Promise<ConcordanceExpansionResult> {
    const { config, corpusVersion, ask } = this.#build;
    return ask(() => expandConcordanceContext({
      documentIndex, tokenIndex, nodeTokenLength, windowTokens: READING_CONTEXT,
    }, corpusVersion, config));
  }
}

async function askTypes(
  build: Build,
  scope: Scope,
  wanted: { query: string; caseSensitive: boolean; offset: number; limit: number },
): Promise<FrequencyTermItem[]> {
  const page = await build.ask(() => queryFrequencyList({
    selection: scope.selection,
    query: wanted.query,
    matchMode: "startsWith",
    minimumFrequency: 1,
    tokenClass: "alphabetic",
    hideStopwords: false,
    groupBy: "surface",
    caseFold: !wanted.caseSensitive,
    language: build.language,
    posFilter: null,
    sortKey: "frequency",
    sortDirection: "desc",
    offset: wanted.offset,
    limit: wanted.limit,
  }, build.config));
  return page.items;
}

/** The most frequent types that begin with what is written. */
export const askSuggestions = (build: Build, scope: Scope, query: string, caseSensitive: boolean): Promise<FrequencyTermItem[]> =>
  askTypes(build, scope, { query, caseSensitive, offset: 0, limit: SUGGESTIONS });

/** Four types that are neither the most frequent nor rare. A small corpus gives those that it has. */
export async function askExamples(build: Build, scope: Scope): Promise<string[]> {
  const all = async (offset: number): Promise<string[]> =>
    (await askTypes(build, scope, { query: "", caseSensitive: false, offset, limit: 500 }))
      .map(({ token }) => token).filter((token) => token.length > 4);
  const further = await all(60);
  const words = further.length >= 4 ? further : await all(0);
  const step = Math.max(1, Math.floor(words.length / 4));
  return words.filter((_, index) => index % step === 0).slice(0, 4);
}
