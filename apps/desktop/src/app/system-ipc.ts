/** The only application-wide import boundary for raw Tauri APIs. */
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { ipcRejection } from "./ipc-error.ts";
import type { ProjectHost } from "./project-host";

export type { BrowserProjectRecord, ProjectHost } from "./project-host";

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await tauriInvoke<T>(command, args);
  } catch (error) {
    // String IPC is retained consistently for this release. Classification is centralised here so
    // a future envelope migration has one rejection boundary and current visible wording remains.
    throw ipcRejection(error);
  }
}

export { listen, type UnlistenFn } from "@tauri-apps/api/event";
export { open, save } from "@tauri-apps/plugin-dialog";
export { getVersion } from "@tauri-apps/api/app";
export { openUrl } from "@tauri-apps/plugin-opener";

export const projectHost: ProjectHost | null = null;
