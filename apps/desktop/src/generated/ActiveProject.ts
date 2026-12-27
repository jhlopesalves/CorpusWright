import type { ProjectLanguage } from "./ProjectLanguage.js";

export type ActiveProject = { name: string, rootPath: string, manifestPath: string, projectVersion: number, prepareExclusionsDigest?: string,
/**
 * Version under which the project was created, and version of this application.
 */
tokenizerVersion?: string, currentTokenizerVersion?: string, sourceRoots: Array<string>, language: ProjectLanguage, description: string | null, };
