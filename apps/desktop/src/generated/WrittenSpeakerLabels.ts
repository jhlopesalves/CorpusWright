import type { CountedSpeakerLabel } from "./CountedSpeakerLabel.js";
import type { SourceSpeakerLabels } from "./SourceSpeakerLabels.js";

export type WrittenSpeakerLabels = {
/**
 * The labels in the text where it was written, from the most frequent.
 */
labels: Array<CountedSpeakerLabel>,
/**
 * Every text that has the same labels, including the one where it was written.
 */
texts: Array<SourceSpeakerLabels>,
/**
 * Occurrences in all those texts.
 */
count: number, };
