import type { UniversalPos } from "./UniversalPos.js";

export type KeynessPartsRow = { upos: UniversalPos, a: number, b: number,
/**
 * Occurrences that A would have at the rate of B.
 */
expected: number,
/**
 * Occurrences of A above or below them. Over all the parts of speech they sum to zero.
 */
difference: number,
/**
 * Absent if either count is zero.
 */
ratio: number | null,
/**
 * 95% interval of the ratio, absent where it cannot be estimated.
 */
low: number | null, high: number | null,
/**
 * Reason that an inferential rate comparison is unavailable.
 */
comparisonUnavailable: string | null,
/**
 * The same interval as a difference, for the occurrences observed in A.
 */
differenceLow: number | null, differenceHigh: number | null, adjustedP: number | null, isKey: boolean, };
