import type { PreparationLineRange } from "./PreparationLineRange.js";

export type StoredPreparationExclusion = { sourceId: string, extractionSha256: string, ranges: Array<PreparationLineRange>,
/**
 * An unavailable or changed original extraction leaves the decision pending.
 */
notApplied: boolean, };
