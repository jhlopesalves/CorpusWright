import type { NgramsSequenceRow } from "./NgramsSequenceRow.js";

export type NgramsSequenceResult = { corpusName: string, length: number, totalSequences: number, offset: number, limit: number, groups: Array<string>, rows: Array<NgramsSequenceRow>, };
