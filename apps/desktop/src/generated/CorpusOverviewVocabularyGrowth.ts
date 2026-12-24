import type { MeanVocabularyGrowthPoint } from "./MeanVocabularyGrowthPoint.js";
import type { VocabularyGrowthPoint } from "./VocabularyGrowthPoint.js";

export type CorpusOverviewVocabularyGrowth = { heapsK: number | null, heapsBeta: number | null, rSquared: number | null,
/**
 * At most 400 points of the mean of all orders, evenly spaced, with the first and the last.
 */
meanPoints: Array<MeanVocabularyGrowthPoint>,
/**
 * At most 400 points of the file order: powers of two and ends of documents.
 */
points: Array<VocabularyGrowthPoint>, reading: string, };
