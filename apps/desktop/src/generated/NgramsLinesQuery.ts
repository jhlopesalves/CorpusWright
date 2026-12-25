import type { AnalysisDocumentSelection } from "./AnalysisDocumentSelection.js";
import type { NgramsLineFilter } from "./NgramsLineFilter.js";
import type { NgramsLineSort } from "./NgramsLineSort.js";

export type NgramsLinesQuery = { input: string, selection: AnalysisDocumentSelection, queryIndex: number, filter: NgramsLineFilter | null, sort: NgramsLineSort, offset: number, limit: number, };
