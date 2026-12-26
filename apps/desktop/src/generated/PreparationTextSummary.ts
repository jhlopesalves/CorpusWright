import type { PreparationLineRange } from "./PreparationLineRange.js";

export type PreparationTextSummary = { sourcePath: string, lines: number, before: number,
/**
 * Tokens that are counted after the exclusions and the cleaning rules.
 */
after: number,
/**
 * Tokens of speaker labels, which stay in the processed text and are not counted.
 */
speakers: number, spans: Array<PreparationLineRange>, };
