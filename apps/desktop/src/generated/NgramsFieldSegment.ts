import type { NgramsSegmentRole } from "./NgramsSegmentRole.js";

export type NgramsFieldSegment = { text: string, role: NgramsSegmentRole, queryIndex: number | null, };
