import type { NgramsSequenceRow } from "./NgramsSequenceRow.js";

export type NgramsSequenceResult = { corpusName: string, length: number, totalSequences: number, offset: number, limit: number, groups: Array<string>,
/**
 * Tokens of the selected texts of each group.
 */
groupTokens: number[], rows: Array<NgramsSequenceRow>, };
