import type { SpeakerLabel } from "./SpeakerLabel.js";

export type CountedSpeakerLabel = { label: SpeakerLabel, count: number,
/**
 * Tokens that leave the counts with it.
 */
tokens: number, };
