import type { KeynessTextRate } from "./KeynessTextRate.js";
import type { KeynessSubcorpusRate } from "./KeynessSubcorpusRate.js";
import type { KeynessShuffleResult } from "./KeynessShuffleResult.js";

export type KeynessWordResult = { word: string, a: Array<KeynessTextRate>, b: Array<KeynessTextRate>, subcorpora: Array<KeynessSubcorpusRate>, shuffle: KeynessShuffleResult, };
