/** What the four lists of Words ask the core, and its answers in one shape. */
import type { CleaningConfig } from "../../../generated/CleaningConfig.js";
import type { ProjectLanguage } from "../../../generated/ProjectLanguage.js";
import type { TermForms } from "../../../generated/TermForms.js";
import {
  queryAnnotatedFrequency,
  queryAnnotatedGroupFrequencies,
  queryFrequencyList,
  queryGroupFrequencies,
  queryTermForms,
  queryTermTopDocuments,
  type AnnotatedTermSelector,
  type FrequencyMatchMode,
  type FrequencyRowSelector,
  type FrequencySortKey,
  type FrequencyTokenClass,
  type SortDirection,
  type TermTopDocuments,
} from "../ipc";
import type { Scope } from "../scope/choice";

export type Unit = "types" | "lemmas" | "stems" | "partsOfSpeech";

/** The settings of the lists. The four share those that they have in common. */
export interface ListSettings {
  query: string;
  matchMode: FrequencyMatchMode;
  /** What the list of types includes. */
  include: FrequencyTokenClass;
  /** The part of speech of the lemmas, or an empty string for all. */
  upos: string;
  minimum: number;
  hideStopwords: boolean;
  caseSensitive: boolean;
}

export interface Order {
  key: Exclude<FrequencySortKey, "rate">;
  direction: SortDirection;
}

/** One build of the analysis, and how to ask about it. */
export interface Build {
  config: CleaningConfig;
  corpusVersion: number;
  language: ProjectLanguage | null;
  /** Ask the core. The question waits while the analysis is being read again after an annotation. */
  ask<Answer>(question: () => Promise<Answer>): Promise<Answer>;
}

export interface ListQuestion {
  unit: Unit;
  settings: ListSettings;
  order: Order;
  scope: Scope;
}

export interface WordRow {
  /** The type, lemma, stem or tag. */
  token: string;
  upos: string | null;
  frequency: number;
  /** Texts in which it occurs. */
  texts: number;
  dispersion: number;
  randomDp: number | null;
  /** Occurrences for each token of the selected texts. */
  share: number;
}

export interface ListPage {
  rows: WordRow[];
  totalRows: number;
  /** The selected texts. */
  documents: number;
  tokens: number;
  /** Whether the regular expression could not be read. */
  invalid: boolean;
}

/** The core counts groups for at most 500 rows at a time. */
export const ROWS_PER_PAGE = 100;
const FORMS = 24;
const TEXTS = 5;

/** What tells one list from another. The same key has the same answer. */
export function listKey({ unit, settings, order, scope }: ListQuestion): string {
  const { query, matchMode, include, upos, minimum, hideStopwords, caseSensitive } = settings;
  const shared = [query.trim(), matchMode, minimum, hideStopwords];
  const own = {
    types: [...shared, include, caseSensitive],
    lemmas: [...shared, upos, caseSensitive],
    stems: shared,
    partsOfSpeech: [],
  }[unit];
  return JSON.stringify([unit, order, scope.selection, own]);
}

export async function askList(question: ListQuestion, offset: number, build: Build, limit = ROWS_PER_PAGE, exportRows = false): Promise<ListPage> {
  const { unit, settings, order, scope } = question;
  const shared = {
    selection: scope.selection,
    language: build.language,
    sortKey: order.key,
    sortDirection: order.direction,
    offset,
    limit,
  };
  const filters = {
    query: settings.query.trim(),
    matchMode: settings.matchMode,
    minimumFrequency: settings.minimum,
    hideStopwords: settings.hideStopwords,
  };
  if (unit === "types" || unit === "stems") {
    const page = await build.ask(() => queryFrequencyList({
      ...shared,
      ...filters,
      tokenClass: unit === "types" ? settings.include : "alphabetic",
      groupBy: unit === "types" ? "surface" : "stem",
      caseFold: unit === "stems" || !settings.caseSensitive,
      posFilter: null,
    }, build.config, exportRows));
    return {
      rows: page.items.map((item) => ({
        token: item.token,
        upos: null,
        frequency: item.frequency,
        texts: item.documentFrequency,
        dispersion: item.dispersion,
        randomDp: item.randomDp,
        share: item.ratePerMillion / 1_000_000,
      })),
      totalRows: page.totalTerms,
      documents: page.selectedDocumentCount,
      tokens: page.scopedTotalTokens,
      invalid: page.queryError !== null,
    };
  }
  const page = await build.ask(() => queryAnnotatedFrequency({
    ...shared,
    ...(unit === "lemmas" ? filters : { query: "", matchMode: "contains", minimumFrequency: 1, hideStopwords: false }),
    mode: unit === "lemmas" ? "lemmaPos" : "pos",
    caseFold: unit === "lemmas" && !settings.caseSensitive,
    posFilter: unit === "lemmas" && settings.upos !== "" ? settings.upos : null,
  }, build.corpusVersion, build.config, exportRows));
  if (page.unavailableMessage !== null) throw new Error(page.unavailableMessage);
  const rows = page.mode === "pos"
    ? page.posRows.map((row) => ({ ...row, token: row.upos }))
    : page.lexRows.map((row) => ({ ...row, token: row.lemma }));
  return {
    rows: rows.map((row) => ({
      token: row.token,
      upos: row.upos,
      frequency: row.raw,
      texts: row.docFreq,
      dispersion: row.dp,
      randomDp: row.randomDp,
      share: row.per10k / 10_000,
    })),
    totalRows: page.totalRows,
    documents: page.selectedDocumentCount,
    tokens: page.totalTokens,
    invalid: page.queryError !== null,
  };
}

/** The occurrences of each row in each subcorpus of the whole corpus. */
export async function askGroups(question: ListQuestion, rows: readonly WordRow[], build: Build, exportRows = false): Promise<number[][]> {
  const { unit, settings } = question;
  if (rows.length === 0) return [];
  if (unit === "types" || unit === "stems") {
    const answer = await build.ask(() => queryGroupFrequencies({
      tokens: rows.map((row) => row.token),
      tokenClass: unit === "types" ? settings.include : "alphabetic",
      groupBy: unit === "types" ? "surface" : "stem",
      caseFold: unit === "stems" || !settings.caseSensitive,
      language: build.language,
      posFilter: null,
    }, build.config, exportRows));
    const byToken = new Map(answer.rows.map(({ token, counts }) => [token, counts]));
    return rows.map((row) => byToken.get(row.token) ?? []);
  }
  const answer = await build.ask(() => queryAnnotatedGroupFrequencies({
    rows: rows.map((row): AnnotatedTermSelector => unit === "lemmas"
      ? { mode: "lemmaPos", lemma: row.token, upos: row.upos! }
      : { mode: "pos", upos: row.upos! }),
  }, build.config, exportRows));
  return answer.counts;
}

export interface RowDetail {
  /** The forms of a stem or of a lemma, or the lemmas of a part of speech. */
  forms: TermForms["items"];
  totalForms: number;
  texts: TermTopDocuments;
}

/** What an open row shows: its forms, or its lemmas, and the texts with most of it. */
export async function askRow(question: ListQuestion, row: WordRow, build: Build): Promise<RowDetail> {
  const { unit, scope: { selection } } = question;
  const selector: FrequencyRowSelector = unit === "stems"
    ? { unit: "stem", token: row.token, tokenClass: "alphabetic", language: build.language }
    : unit === "lemmas"
      ? { unit: "lemma", lemma: row.token, upos: row.upos! }
      : { unit: "partOfSpeech", upos: row.upos! };
  const askTexts = build.ask(() => queryTermTopDocuments({ selection, row: selector, limit: TEXTS }, build.config));
  if (unit !== "partsOfSpeech") {
    const [texts, forms] = await Promise.all([
      askTexts,
      build.ask(() => queryTermForms({ selection, row: selector, limit: FORMS }, build.config)),
    ]);
    return { forms: forms.items, totalForms: forms.totalForms, texts };
  }
  const [texts, lemmas] = await Promise.all([askTexts, build.ask(() => queryAnnotatedFrequency({
    selection,
    mode: "lemmaPos",
    query: "",
    matchMode: "contains",
    minimumFrequency: 1,
    hideStopwords: false,
    caseFold: true,
    language: build.language,
    posFilter: row.upos,
    sortKey: "frequency",
    sortDirection: "desc",
    offset: 0,
    limit: FORMS,
  }, build.corpusVersion, build.config))]);
  return {
    forms: lemmas.lexRows.map(({ lemma, raw }) => ({ token: lemma, frequency: raw })),
    totalForms: lemmas.totalRows,
    texts,
  };
}
