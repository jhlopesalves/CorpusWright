/**
 * Application-lifetime state shared across Project, Prepare, and Analyse.
 *
 * Corpus versions and feature request generations guard asynchronous work. Feature controllers own
 * mutation and reset boundaries; this module owns the aggregate identity only.
 */
import type { CleaningConfig } from "../generated/CleaningConfig.js";
import { createDefaultCleaningConfig } from "../features/prepare/cleaning/config";
import type { DocumentRecord } from "../generated/DocumentRecord.js";
import type { ProjectSource } from "../generated/ProjectSource.js";
import type { ProjectSourceSummary } from "../generated/ProjectSourceSummary.js";
import type { CorpusOverview } from "../features/analyse/ipc";
import type { ActiveProject } from "../generated/ActiveProject.js";

export type { ActiveProject };

/** The views of the bar. Words and Search are two panes of the Analyse workbench. */
export type ViewId = "prepare" | "corpus" | "words" | "search" | "ngrams" | "keyness";

export const state = {
  activeProject: null as ActiveProject | null,
  activeView: "prepare" as ViewId,
  analysisCorpus: null as CorpusOverview | null,
  /** The settings that the analysis was built with. The core answers questions about it only with these. */
  analysisConfig: null as CleaningConfig | null,
  sourceManifestVersion: 1,
  projectSources: [] as ProjectSource[],
  projectSourceSummary: null as ProjectSourceSummary | null,
  projectSourcePageLimit: 200,
  projectSourceQueryGeneration: 0,
  projectSourceQueryPending: false,
  projectCorpusFileCount: 0,
  currentCorpusVersion: 0,
  // The analysis still reads these two; a project fills neither.
  allFiles: [] as DocumentRecord[],
  cleanedTokenCountText: null as string | null,
  selectedProjectSourceIds: new Set<string>(),
  selectedProjectSourcesById: new Map<string, ProjectSource>(),
  currentCorpusRoot: null as string | null,
  activeCleaningConfig: createDefaultCleaningConfig() as CleaningConfig,
};
