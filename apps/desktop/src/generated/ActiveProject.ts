import type { ProjectLanguage } from "./ProjectLanguage.js";

export type ActiveProject = { name: string, rootPath: string, manifestPath: string, projectVersion: number, prepareExclusionsDigest?: string, sourceRoots: Array<string>, language: ProjectLanguage, description: string | null, };
