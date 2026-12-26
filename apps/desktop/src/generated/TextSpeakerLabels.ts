import type { CountedSpeakerLabel } from "./CountedSpeakerLabel.js";

export type TextSpeakerLabels = { sourcePath: string,
/**
 * Whether the labels found alternate as speakers do.
 */
speakers: boolean,
/**
 * The labels found by the rule.
 */
found: Array<CountedSpeakerLabel>,
/**
 * The labels that are not counted.
 */
chosen: Array<CountedSpeakerLabel>,
/**
 * The cleaning rules change the text so that its labels cannot be left out of the counts.
 */
notApplied: boolean, };
