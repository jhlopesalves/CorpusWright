import type { FrequencySpectrumPoint } from "./FrequencySpectrumPoint.js";
import type { CoverageCurvePoint } from "./CoverageCurvePoint.js";
import type { DispersionBand } from "./DispersionBand.js";
import type { ProfileTypeList } from "./ProfileTypeList.js";

export type CorpusProfile = {
/**
 * Token count of every document, in ascending order.
 */
documentLengths: Array<number>,
/**
 * Every frequency that occurs, in ascending order.
 */
frequencySpectrum: Array<FrequencySpectrumPoint>,
/**
 * Ranks 1 to 60, then ranks at equal logarithmic steps up to the last type.
 */
coverageCurve: Array<CoverageCurvePoint>, dispersionBands: Array<DispersionBand>,
/**
 * Types made of digits and numeric separators, as the overview counts them.
 */
numericOnlyTypes: ProfileTypeList,
/**
 * Types of one Unicode scalar that is not a digit.
 */
singleCharacterTypes: ProfileTypeList,
/**
 * Types with 1,000 or more occurrences and DP of 0.5 or higher, highest DP first.
 */
frequentConcentratedTypes: ProfileTypeList,
/**
 * Types in at least 90% of the documents.
 */
widespreadTypes: ProfileTypeList, };
