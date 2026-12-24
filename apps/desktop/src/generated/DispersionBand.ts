import type { DispersionPercentiles } from "./DispersionPercentiles.js";

export type DispersionBand = { minimumFrequency: number,
/**
 * Highest frequency in the band; the last band has no upper limit.
 */
maximumFrequency: number | null, typeCount: number,
/**
 * Absent when no type falls in the band.
 */
percentiles: DispersionPercentiles | null,
/**
 * Median, over the types of the band, of the mean DP when their occurrences are placed at
 * random. Absent when no type falls in the band.
 */
medianRandomDispersion: number | null, };
