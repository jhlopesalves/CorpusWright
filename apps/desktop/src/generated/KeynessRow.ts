import type { KeynessSide } from "./KeynessSide.js";

export type KeynessRow = { word: string, a: KeynessSide, b: KeynessSide, evidence: number, adjustedP: number, isKey: boolean, isStopword: boolean,
/**
 * Signed log2 rate ratio for the plot, with half an occurrence only for an absent type.
 */
log2Ratio: number,
/**
 * Ratio A/B and its interval, absent if either count is zero.
 */
ratio: number | null, low: number | null, high: number | null,
/**
 * Posterior mean and interval on the log2 scale.
 */
shrunken: number, shrunkenLow: number, shrunkenHigh: number, };
