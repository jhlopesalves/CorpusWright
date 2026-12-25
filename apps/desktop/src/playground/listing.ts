/** What the page of corpora shows and how its filters choose, apart from how it is drawn. */
import type { Corpus } from "./catalogue";

/** With more corpora than this, the page gains filters, an index of languages and a sorted list. */
export const PLAIN_LIST_LIMIT = 12;

export type Medium = "spoken" | "written" | "prepared speech";
export type Order = "name" | "period" | "tokens";

/** How a corpus is presented in the list. The years serve the filter, the text the reader. */
export interface Listing {
  contents: string;
  medium: Medium[];
  period: { text: string; years: Array<[number, number]> };
}

export interface Filters {
  text: string;
  language: string;
  medium: string;
  period: string;
}

export const NO_FILTERS: Readonly<Filters> = { text: "", language: "", medium: "", period: "" };

export const PERIODS: ReadonlyArray<{ name: string; from: number; to: number }> = [
  { name: "Before 1800", from: -Infinity, to: 1799 },
  { name: "1800 to 1899", from: 1800, to: 1899 },
  { name: "1900 to 1949", from: 1900, to: 1949 },
  { name: "1950 to 1999", from: 1950, to: 1999 },
  { name: "Since 2000", from: 2000, to: Infinity },
];

const languages = new Intl.DisplayNames(["en-GB"], { type: "language" });

export function languageName(code: string): string {
  return languages.of(code) ?? code;
}

/** The languages of the corpora, in the order of their names. */
export function languagesOf(corpora: Corpus[]): string[] {
  return [...new Set(corpora.map(corpus => corpus.language))]
    .sort((a, b) => languageName(a).localeCompare(languageName(b), "en-GB"));
}

export function mediumText(corpus: Corpus): string {
  const text = (corpus.list?.medium ?? []).join(" and ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function tokensText(tokens: number): string {
  return tokens < 100_000 ? tokens.toLocaleString("en-GB") : `${(tokens / 1e6).toFixed(1)} million`;
}

function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function contains(corpus: Corpus, text: string): boolean {
  const words = plain(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const searched = plain([
    corpus.name, languageName(corpus.language), corpus.list?.contents ?? "", corpus.description, corpus.source.name,
    ...corpus.analysis.subcorpora.map(group => group.name),
  ].join("\n"));
  return words.every(word => searched.includes(word));
}

/** The corpora that pass every filter. A corpus without the fact that a filter asks for does not pass it. */
export function choose(corpora: Corpus[], filters: Filters): Corpus[] {
  const period = PERIODS.find(item => item.name === filters.period);
  return corpora.filter(corpus =>
    (!filters.language || corpus.language === filters.language)
    && (!filters.medium || (corpus.list?.medium ?? []).some(medium => medium === filters.medium))
    && (!period || (corpus.list?.period.years ?? []).some(([from, to]) => from <= period.to && to >= period.from))
    && contains(corpus, filters.text));
}

export function sort(corpora: Corpus[], order: Order): Corpus[] {
  const byName = (a: Corpus, b: Corpus) => a.name.localeCompare(b.name, "en-GB");
  const start = (corpus: Corpus) => corpus.list?.period.years[0]?.[0] ?? Infinity;
  const compare = {
    name: byName,
    period: (a: Corpus, b: Corpus) => (start(a) === start(b) ? byName(a, b) : start(a) - start(b)),
    tokens: (a: Corpus, b: Corpus) => b.analysis.tokens - a.analysis.tokens || byName(a, b),
  }[order];
  return [...corpora].sort(compare);
}
