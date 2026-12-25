import type { KeynessGroup } from "./KeynessGroup.js";
import type { KeynessRow } from "./KeynessRow.js";

export type KeynessResult = { a: KeynessGroup, b: KeynessGroup, wordsCompared: number, keyWords: number, rows: Array<KeynessRow>, };
