import type { ConcordanceRow } from "./ConcordanceRow.js";

export type NgramsLineItem = { row: ConcordanceRow, corpusId: string, corpusName: string, subcorpus: string, title: string, markedTokens: Array<string>, };
