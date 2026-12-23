import type { PassagePosition } from "./PassagePosition.js";
import type { PassagePlace } from "./PassagePlace.js";

export type RepeatedPassage = { first: string, last: string, lines: number, texts: number, textsTotal: number, varying: number, position: number, place: PassagePosition, words: number, places: Array<PassagePlace>, };
