import type { NgramsNeighbourKind } from "./NgramsNeighbourKind.js";

export type NgramsSingleNeighbour = { kind: NgramsNeighbourKind, word: string, count: number, texts: number, };
