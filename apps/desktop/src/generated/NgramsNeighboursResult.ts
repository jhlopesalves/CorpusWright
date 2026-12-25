import type { NgramsSingleNeighbour } from "./NgramsSingleNeighbour.js";
import type { NgramsContrastNeighbour } from "./NgramsContrastNeighbour.js";

export type NgramsNeighboursResult = { before: Array<NgramsSingleNeighbour>, after: Array<NgramsSingleNeighbour>, focusTotal: number, otherTotal: number, words: Array<NgramsContrastNeighbour>, };
