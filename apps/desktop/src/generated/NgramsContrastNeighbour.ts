import type { NgramsNeighbourKind } from "./NgramsNeighbourKind.js";

export type NgramsContrastNeighbour = { kind: NgramsNeighbourKind, word: string, focusCount: number, otherCount: number, focusShare: number, otherShare: number, texts: number, g2: number, logRatio: number, };
