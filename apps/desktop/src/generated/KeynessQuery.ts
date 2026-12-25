import type { AnalysisDocumentSelection } from "./AnalysisDocumentSelection.js";
import type { FrequencyTokenClass } from "./FrequencyTokenClass.js";

export type KeynessQuery = { a: AnalysisDocumentSelection,
/**
 * None compares with every text not in A.
 */
b: AnalysisDocumentSelection | null, tokenClass: FrequencyTokenClass, language: string | null, };
