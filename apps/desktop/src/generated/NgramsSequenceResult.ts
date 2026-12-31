import type { NgramsSequenceRow } from "./NgramsSequenceRow.js";

export type NgramsSequenceResult = { corpusName: string, length: number, totalSequences: number, offset: number, limit: number, groups: Array<string>, selectedTexts: number, selectedTokens: number,
/**
 * Tokens of the selected texts of each group.
 */
groupTokens: number[], rows: Array<NgramsSequenceRow>, };
