import type { DispersionPercentiles } from "./DispersionPercentiles.js";

export type DispersionBand = { minimumFrequency: number,
/**
 * Highest frequency in the band; the last band has no upper limit.
 */
maximumFrequency: number | null, typeCount: number,
/**
 * Absent when no type falls in the band.
 */
percentiles: DispersionPercentiles | null, };
