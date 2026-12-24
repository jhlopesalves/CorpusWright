import type { DispersionReference } from "./DispersionReference.js";

export type VocabularyMap = {
/**
 * Types that reach the minimum frequency, including any left out of the arrays.
 */
totalTypes: number,
/**
 * True when the arrays stop before the last of these types.
 */
truncated: boolean, tokens: Array<string>, frequencies: Array<number>, documentFrequencies: Array<number>, dispersions: Array<number>,
/**
 * One for each different value in `frequencies`, lowest frequency first.
 */
dispersionReferences: Array<DispersionReference>, };
