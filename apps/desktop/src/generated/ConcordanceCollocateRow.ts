import type { ConcordanceCollocatePositionCounts } from "./ConcordanceCollocatePositionCounts.js";

export type ConcordanceCollocateRow = { surface: string,
/**
 * Tokens of the collocate inside at least one window, each once.
 */
o11: number, o12: number, o21: number, o22: number,
/**
 * Tokens of the collocate in the selected texts.
 */
collocateFrequency: number, positionCounts: ConcordanceCollocatePositionCounts, mi: number | null, mi3: number | null, tScore: number | null, zScore: number | null, g2: number | null, logRatio: number | null, };
