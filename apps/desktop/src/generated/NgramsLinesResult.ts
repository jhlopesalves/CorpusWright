import type { NgramsLineItem } from "./NgramsLineItem.js";

export type NgramsLinesResult = { queryIndex: number, totalLines: number, offset: number, limit: number, rows: Array<NgramsLineItem>, };
