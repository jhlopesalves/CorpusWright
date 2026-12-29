/** Commands of the application that take long here, with their progress and a way to leave them. */
import type { ExportedArchive } from "./messages";
import { showWork } from "./notices";
import { askProject, cancelImport, invoke, subscribe } from "./workers";

export const FILES_COMMAND = "fast_import_project_source_files_command";
export const FOLDER_COMMAND = "fast_import_project_source_folder_command";
export const EXPORT_COMMAND = "export_corpus_command";

interface Amount { current: number; total: number }

export async function shown<T>(name: string, event: string, cancel: () => void, work: () => Promise<T>): Promise<T> {
  const row = showWork(name, cancel);
  const silence = subscribe(event, ({ payload }) => {
    const { current, total } = payload as Amount;
    row.at(current, total);
  });
  try {
    return await work();
  } finally {
    silence();
    row.end();
  }
}

/** Bring files into a project that is being made. They still wait when it is cancelled. */
export function bringFiles<T>(work: () => Promise<T>): Promise<T> {
  return shown("Adding files to the project", "project-source-import-progress", cancelImport, work);
}

/** Bring files into the open project. What was chosen is given up when it is cancelled. */
export async function addFiles<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await bringFiles(work);
  } catch (error) {
    await askProject({ kind: "clearIntake" }).catch(() => undefined);
    throw error;
  }
}

export function exportArchive(args: Record<string, unknown>): Promise<ExportedArchive> {
  return shown("Exporting texts", "export-progress", () => void invoke("cancel_export_command"),
    () => invoke<ExportedArchive>(EXPORT_COMMAND, args));
}
