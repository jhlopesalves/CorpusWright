import type { AnalysisDocumentSelection } from "./AnalysisDocumentSelection.js";
import type { NgramsSequenceSort } from "./NgramsSequenceSort.js";

export type NgramsSequenceQuery = { selection: AnalysisDocumentSelection, length: number, minimumTexts: number, includeStopwordsOnly: boolean, sort: NgramsSequenceSort, offset: number, limit: number, };
