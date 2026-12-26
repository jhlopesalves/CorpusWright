import type { PreparationLineRange } from "./PreparationLineRange.js";
import type { SpeakerLabel } from "./SpeakerLabel.js";

export type StoredPreparationExclusion = { sourceId: string, extractionSha256: string, ranges: Array<PreparationLineRange>,
/**
 * Speaker labels of this text that are not counted.
 */
labels: Array<SpeakerLabel>,
/**
 * An unavailable or changed original extraction leaves the decision pending.
 */
notApplied: boolean, };
