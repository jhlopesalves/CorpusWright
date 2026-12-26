import type { KeynessPartWord } from "./KeynessPartWord.js";
import type { KeynessTextCount } from "./KeynessTextCount.js";
import type { UniversalPos } from "./UniversalPos.js";

export type KeynessPartResult = { upos: UniversalPos,
/**
 * Every text of the group, also without occurrences.
 */
a: Array<KeynessTextCount>, b: Array<KeynessTextCount>,
/**
 * The words with the largest differences, above zero and below it.
 */
more: Array<KeynessPartWord>, fewer: Array<KeynessPartWord>, };
