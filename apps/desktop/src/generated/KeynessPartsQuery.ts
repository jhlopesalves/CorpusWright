import type { AnalysisDocumentSelection } from "./AnalysisDocumentSelection.js";

export type KeynessPartsQuery = { a: AnalysisDocumentSelection,
/**
 * None compares with every text not in A.
 */
b: AnalysisDocumentSelection | null, };
