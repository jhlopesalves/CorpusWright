import type { AnalysisDocumentSelection } from "./AnalysisDocumentSelection.js";

export type ConcordanceProfileQuery = { selection: AnalysisDocumentSelection, query: string, caseSensitive: boolean,
/**
 * Intervals for the whole corpus, at most 4,000. The groups share them by their size.
 */
intervals: number, };
