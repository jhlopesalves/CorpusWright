import type { PreparationExclusionSet } from "./PreparationExclusionSet.js";
import type { SourceSpeakerLabels } from "./SourceSpeakerLabels.js";
import type { PreparationExclusions } from "./PreparationExclusions.js";

export type PreparationExclusionReport = { set: PreparationExclusionSet, digest: string | null,
/**
 * Current source paths with successfully resolved original-text decisions.
 */
applied: Array<PreparationExclusions>,
/**
 * Current source paths with the speaker labels that are not counted.
 */
speakerLabels: Array<SourceSpeakerLabels>, textsNotApplied: number, };
