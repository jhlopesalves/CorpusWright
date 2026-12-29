import type { ProjectSource } from "./ProjectSource.js";
import type { ProjectSourcePdfProfile } from "./ProjectSourcePdfProfile.js";

export type FileExtractionPlan = { source: ProjectSource, profile: ProjectSourcePdfProfile | null, };
