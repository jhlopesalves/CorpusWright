export type KeynessShuffleResult = {
/**
 * Shuffles by ratio, without those that leave a group with no occurrence.
 */
counts: Array<number>,
/**
 * Shuffles in which the first group has none of the occurrences.
 */
noneInA: number,
/**
 * Shuffles in which the first group has all of the occurrences.
 */
allInA: number, log2Extent: number, observed: number, atLeastAsLarge: number, shuffles: number, };
