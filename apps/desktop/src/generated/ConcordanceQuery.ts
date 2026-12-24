import type { AnalysisDocumentSelection } from "./AnalysisDocumentSelection.js";
import type { ConcordanceContextFilterDirection } from "./ConcordanceContextFilterDirection.js";
import type { ConcordanceSortKey } from "./ConcordanceSortKey.js";

export type ConcordanceQuery = { selection: AnalysisDocumentSelection, query: string, contextFilter: string | null, contextFilterDirection: ConcordanceContextFilterDirection,
/**
 * Tokens on each side that the filter reads, from 1 to 20. Without it the filter reads the
 * context that is shown.
 */
contextFilterWindowTokens?: number | null, caseSensitive: boolean, sortKeys: Array<ConcordanceSortKey>, windowTokens: number, offset: number, limit: number, includeRows: boolean, distributionOffset: number, distributionLimit: number, includeDistribution: boolean, };
