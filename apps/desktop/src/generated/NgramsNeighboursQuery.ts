import type { AnalysisDocumentSelection } from "./AnalysisDocumentSelection.js";

export type NgramsNeighboursQuery = { input: string, selection: AnalysisDocumentSelection, after: boolean, wide: boolean, focus: number, };
