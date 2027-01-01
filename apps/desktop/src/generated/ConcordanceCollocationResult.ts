import type { ConcordanceCollocationDirection } from "./ConcordanceCollocationDirection.js";
import type { ConcordanceCollocationMeasure } from "./ConcordanceCollocationMeasure.js";
import type { ConcordanceCollocationSortKey } from "./ConcordanceCollocationSortKey.js";
import type { SortDirection } from "./SortDirection.js";
import type { ConcordanceCollocateRow } from "./ConcordanceCollocateRow.js";

export type ConcordanceCollocationResult = { query: string, caseSensitive: boolean, span: number, direction: ConcordanceCollocationDirection, minCooccurrence: number, minCollocateFrequency: number, hideStopwords: boolean, sortMeasure: ConcordanceCollocationMeasure, sortKey: ConcordanceCollocationSortKey, sortDirection: SortDirection, limit: number,
/**
 * Tokens inside at least one window, each once. The sides overlap, so the value for both
 * can be lower than the sum of the other two.
 */
r1: number,
/**
 * Tokens of the selected texts, without those that belong to an occurrence of the query.
 */
n: number,
/**
 * Occurrences of the query.
 */
fNode: number, totalCandidates: number, rows: Array<ConcordanceCollocateRow>,
/**
 * The independently bounded association list; the plot retains all candidates in rows.
 */
associationRows: Array<ConcordanceCollocateRow>, associationCandidates: number, };
