import type { KeynessSide } from "./KeynessSide.js";

export type KeynessRow = { word: string, a: KeynessSide, b: KeynessSide, evidence: number,
/**
 * Absent if the comparison falls outside the calibrated sizes.
 */
adjustedP: number | null, isKey: boolean,
/**
 * Fitted occurrences per token, using the alternative likelihood.
 */
fittedRateA: number, fittedRateB: number, directionDisagreement: boolean, isStopword: boolean,
/**
 * Signed log2 rate ratio for the plot, with half an occurrence only for an absent type.
 */
log2Ratio: number,
/**
 * Ratio A/B and its interval, absent if either count is zero.
 */
ratio: number | null, low: number | null, high: number | null,
/**
 * Posterior mean and normal-approximation interval on the log2 scale.
 * Absent when the calibrated input variance is unavailable.
 */
shrunken: number | null, shrunkenLow: number | null, shrunkenHigh: number | null, };
