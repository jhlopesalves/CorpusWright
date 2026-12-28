/** What the page and its two workers say to each other. */

/** A file of a project, or its absence, as the project worker leaves it after a command. */
export interface FileChange {
  path: string;
  bytes: Uint8Array | null;
}

/** What a command changed in the project, for the worker that calculates. */
export interface ProjectChange {
  files: FileChange[];
  /** Folders that are no longer in memory. */
  dropped: string[];
  /** The exclusions or the speaker labels are others. */
  decisions: boolean;
}

export interface Usage {
  files: number;
  bytes: number;
}

export type ProjectRequest =
  | { id: number; kind: "stage"; batch: string; files: Array<{ path: string; bytes: ArrayBuffer }> }
  /** Give up the files that were chosen, or those of one choice. */
  | { id: number; kind: "clearIntake"; folder?: string }
  | { id: number; kind: "usage"; folder: string }
  | { id: number; kind: "list" }
  | { id: number; kind: "remove"; projectId: string }
  /** Make a project with these files, or nothing at all. */
  | { id: number; kind: "create"; request: { rootPath: string }; files: string[] }
  | { id: number; kind: "command"; command: string; args: Record<string, unknown> };

/** Leave the files that are being brought into a project. It has no answer: the request that is left has one. */
export interface CancelImport { kind: "cancel" }

export type CalculationRequest =
  | { kind: "change"; change: ProjectChange }
  /** The settings that the screen shows now. Counts with other settings are of no use. */
  | { kind: "settings"; cleaningConfig: string }
  /** Leave the work of a command. The request that is left is answered with an error. */
  | { kind: "cancel"; command: string }
  | { id: number; kind: "command"; command: string; args: Record<string, unknown> };

export type WorkerAnswer =
  | { id: number; answer: unknown }
  | { id: number; error: string }
  | { event: string; payload: unknown }
  | { change: ProjectChange };

/** The answer of an export: what was written, and the file. */
export interface ExportedArchive {
  files_exported: number;
  warnings_count: number;
  archive: Uint8Array;
}

/** What is said of a request that the person cancelled. */
export const IMPORT_CANCELLED = "Import cancelled.";
export const EXPORT_CANCELLED = "Export cancelled.";

/** Which projects the storage of the browser does not have as they are now, and why. */
export const STORAGE_EVENT = "browser-storage-status";

export type StorageStatus = "kept" | "unavailable" | "full" | "failed";

export interface StorageState {
  /** What became of the last write. */
  status: StorageStatus;
  /** The projects with changes that were refused. They are tried again. */
  refused: string[];
  /** The projects that the storage had, and lost. They are only in memory. */
  erased: string[];
}

export function projectIdFromRoot(rootPath: string): string | null {
  return rootPath.replace(/\\/g, "/").match(/^\/projects\/([^/]+)(?:\/|$)/)?.[1] ?? null;
}

export function projectFolder(projectId: string): string {
  return `/projects/${projectId}`;
}
