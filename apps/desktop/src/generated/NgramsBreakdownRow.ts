import type { NgramsRatePoint } from "./NgramsRatePoint.js";

export type NgramsBreakdownRow = { name: string, tokens: number, queries: Array<NgramsRatePoint>, };
