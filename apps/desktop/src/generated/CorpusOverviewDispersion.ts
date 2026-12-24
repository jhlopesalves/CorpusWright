import type { DispersionProfileBucket } from "./DispersionProfileBucket.js";
import type { CorpusOverviewDispersionPlane } from "./CorpusOverviewDispersionPlane.js";
import type { DispersionRosterEntry } from "./DispersionRosterEntry.js";
import type { UniversalType } from "./UniversalType.js";

export type CorpusOverviewDispersion = { frequentTypes: number, highDpFrequentTypes: number, medianDp: number | null,
/**
 * Median, over the same types, of the mean DP when their occurrences are placed at random.
 */
medianRandomDp: number | null, profileBuckets: Array<DispersionProfileBucket>, plane: CorpusOverviewDispersionPlane | null, roster: Array<DispersionRosterEntry>, dfIn1Count: number, dfIn2To9Count: number, dfIn10To99Count: number, dfIn100PlusCount: number, dfInAllCount: number, dfIn1SampleTypes: Array<string>, dfIn2To9SampleTypes: Array<string>, dfIn10To99SampleTypes: Array<string>, dfIn100PlusSampleTypes: Array<string>, dfInAllSampleTypes: Array<string>, dfIn1Share: number | null, dfIn2To9Share: number | null, dfIn10To99Share: number | null, dfIn100PlusShare: number | null, dfInAllShare: number | null, dfAtLeast1pctCount: number, dfAtLeast1pctSampleTypes: Array<string>, dfAtLeast1pctShare: number | null, dfAtLeast10pctCount: number, dfAtLeast10pctSampleTypes: Array<string>, dfAtLeast10pctShare: number | null, dfAtLeast50pctCount: number, dfAtLeast50pctSampleTypes: Array<string>, dfAtLeast50pctShare: number | null, dfAtLeast90pctCount: number, dfAtLeast90pctSampleTypes: Array<string>, dfAtLeast90pctShare: number | null, universalTypes: Array<UniversalType>, medianDocumentsPerType: number | null, reading: string, };
