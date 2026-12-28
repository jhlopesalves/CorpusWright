/** What the page and its worker say to each other. */

/** A file of a project, or its absence, as a command leaves it. */
export interface FileChange {
  path: string;
  bytes: Uint8Array | null;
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
  | { id: number; kind: "command"; command: string; args: Record<string, unknown> };

export type WorkerAnswer =
  | { id: number; answer: unknown }
  | { id: number; error: string }
  | { event: string; payload: unknown };

/** Whether the last changes of the open project are in the storage of the browser. */
export const STORAGE_EVENT = "browser-storage-status";

export type StorageStatus = "kept" | "unavailable" | "failed";

export function projectIdFromRoot(rootPath: string): string | null {
  return rootPath.replace(/\\/g, "/").match(/^\/projects\/([^/]+)(?:\/|$)/)?.[1] ?? null;
}

export function projectFolder(projectId: string): string {
  return `/projects/${projectId}`;
}
