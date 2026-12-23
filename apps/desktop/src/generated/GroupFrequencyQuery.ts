import type { FrequencyTokenClass } from "./FrequencyTokenClass.js";
import type { FrequencyGroupMode } from "./FrequencyGroupMode.js";

export type GroupFrequencyQuery = {
/**
 * Terms as the list shows them, at most 500.
 */
tokens: Array<string>, tokenClass: FrequencyTokenClass, groupBy: FrequencyGroupMode, caseFold: boolean, language: string | null, posFilter: string | null, };
