export type NgramsTimeBin = { year: number, tokens: number, counts: number[], baseTokens: number[],
/**
 * For each query, the texts of the period in its base, and those that contain it.
 */
baseTexts: Array<number>, contributingTexts: Array<number>, texts: Array<number>,
/**
 * The 95% interval of each count goes from the count divided by this factor to the count
 * multiplied by it. It comes from the variation between the texts of the period, and is
 * absent without occurrences or with fewer than two texts.
 */
intervalFactors: Array<number | null>, };
