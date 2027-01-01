import type { KeynessPartsGroup } from "./KeynessPartsGroup.js";
import type { KeynessPartsRow } from "./KeynessPartsRow.js";

export type KeynessPartsResult = { a: KeynessPartsGroup, b: KeynessPartsGroup, compared: number,
/**
 * Whether the marking policy has been validated and is available.
 */
testAvailable: boolean,
/**
 * From the largest difference above zero to the largest below it.
 */
rows: Array<KeynessPartsRow>, };
