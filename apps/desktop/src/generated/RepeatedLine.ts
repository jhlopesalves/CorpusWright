import type { PassagePosition } from "./PassagePosition.js";
import type { PassagePlace } from "./PassagePlace.js";

export type RepeatedLine = { place: PassagePosition,
/**
 * The representative line's lexical count multiplied by its occurrences.
 */
words: number, line: string, forms: number, occurrences: number, texts: number, places: Array<PassagePlace>, };
