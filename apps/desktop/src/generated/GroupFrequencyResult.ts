import type { GroupFrequencyRow } from "./GroupFrequencyRow.js";
import type { FrequencyNotice } from "./FrequencyNotice.js";

export type GroupFrequencyResult = { rows: Array<GroupFrequencyRow>,
/**
 * The fallbacks that the list reports for the same options.
 */
notices: Array<FrequencyNotice>, };
