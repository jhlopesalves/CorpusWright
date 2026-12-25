import type { NgramsFieldSegment } from "./NgramsFieldSegment.js";

export type NgramsParsedField = { segments: Array<NgramsFieldSegment>, omittedQueries: number, };
