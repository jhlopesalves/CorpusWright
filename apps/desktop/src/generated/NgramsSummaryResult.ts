import type { NgramsFieldSegment } from "./NgramsFieldSegment.js";
import type { NgramsQuerySummary } from "./NgramsQuerySummary.js";
import type { NgramsShareInterval } from "./NgramsShareInterval.js";
import type { NgramsBreakdownRow } from "./NgramsBreakdownRow.js";

export type NgramsSummaryResult = { segments: Array<NgramsFieldSegment>, omittedQueries: number, multiCorpus: boolean, datesComparable: boolean, selectedTexts: number, selectedTokens: number, queries: Array<NgramsQuerySummary>, shareOfFirst: NgramsShareInterval | null, rows: Array<NgramsBreakdownRow>, };
