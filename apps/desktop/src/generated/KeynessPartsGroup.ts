export type KeynessPartsGroup = { texts: number,
/**
 * Selected texts with at least one annotated part. Only these enter the variance.
 */
contributingTexts: number,
/**
 * Tokens with a part of speech, a contraction counting once in each of its parts.
 */
tokens: number,
/**
 * Share of them in the longest text.
 */
longestShare: number, };
