import type { AnalysisDocumentSelection } from "./AnalysisDocumentSelection.js";
import type { FrequencyRowSelector } from "./FrequencyRowSelector.js";

export type FrequencyRowQuery = { selection: AnalysisDocumentSelection, row: FrequencyRowSelector,
/**
 * At most 500.
 */
limit: number, };
