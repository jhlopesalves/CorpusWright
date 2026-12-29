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

export async function saveAnalysisResult(file: import("../features/result-export/types").ResultFile,
  format: import("../features/result-export/types").ExportFormat, signal: AbortSignal): Promise<boolean> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({ defaultPath: file.name + "." + format, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
  if (!path || signal.aborted) return false;
  const result = await invoke<ArrayBuffer>("make_result_file_command", { file, format });
  signal.throwIfAborted();
  const bytes = Array.from(new Uint8Array(result));
  const record = format === "csv" ? await invoke<ArrayBuffer>("make_result_file_command", {file,format:"record"}) : null;
  signal.throwIfAborted();
  await invoke("save_result_bytes_command", { path, bytes });
  if (record) {
    const recordPath = path.replace(/\.csv$/i, "") + "-record.txt";
    await invoke("save_result_bytes_command", { path: recordPath, bytes: Array.from(new Uint8Array(record)) });
  }
  return true;
}
