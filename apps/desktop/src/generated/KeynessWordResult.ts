import type { KeynessTextCount } from "./KeynessTextCount.js";
import type { KeynessSubcorpusCount } from "./KeynessSubcorpusCount.js";
import type { KeynessShuffleResult } from "./KeynessShuffleResult.js";

export type KeynessWordResult = { word: string, a: Array<KeynessTextCount>, b: Array<KeynessTextCount>, subcorpora: Array<KeynessSubcorpusCount>, shuffle: KeynessShuffleResult,
/**
 * The strongest single deletion resolving opposed fitted and observed directions.
 * Absent if no single deletion resolves the disagreement.
 */
directionInfluence: KeynessTextCount | null, };
