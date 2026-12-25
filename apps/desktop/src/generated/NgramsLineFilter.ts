import type { NgramsNeighbourKind } from "./NgramsNeighbourKind.js";

export type NgramsLineFilter = { form: string | null, neighbourKind: NgramsNeighbourKind | null, neighbourWord: string | null, after: boolean, wide: boolean, };
