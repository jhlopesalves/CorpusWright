import type { ProjectSourcePdfProfile } from "./ProjectSourcePdfProfile.js";
import type { StoredPreparationExclusion } from "./StoredPreparationExclusion.js";

export type FileIntakeDecision = { awaiting_extraction: boolean, set_aside: boolean, accepted_profile: ProjectSourcePdfProfile | null, suspended_exclusion: StoredPreparationExclusion | null, };
