import { announceDecision } from "../../../app/decisions";
import { state } from "../../../app/state";
import type { CleaningConfig } from "../../../generated/CleaningConfig.js";
import { invoke } from "../ipc";
import { createDefaultCleaningConfig } from "./config";

// A save owns a snapshot and a root. Reopening the same project waits for its
// pending write, and changes to another project cannot reorder that write.
const pendingWrites = new Map<string, Promise<void>>();

export async function readProjectCleaningConfig(rootPath: string): Promise<CleaningConfig> {
  await pendingWrites.get(rootPath);
  const config = await invoke<CleaningConfig | null>("read_prepare_settings_command", { rootPath });
  return config ?? createDefaultCleaningConfig();
}

export function saveProjectCleaningConfig(config: CleaningConfig = state.activeCleaningConfig): Promise<void> {
  const rootPath = state.activeProject?.rootPath;
  if (!rootPath) return Promise.resolve();

  const cleaningConfig = structuredClone(config);
  delete cleaningConfig.prepare_exclusions_digest;
  const previous = pendingWrites.get(rootPath);
  const write = (previous?.catch(() => undefined) ?? Promise.resolve()).then(() =>
    invoke<void>("save_prepare_settings_command", { rootPath, cleaningConfig })
  );
  pendingWrites.set(rootPath, write);
  announceDecision({ command: "save_prepare_settings_command", rootPath, args: () => ({ cleaningConfig }), stored: write });
  const clear = () => {
    if (pendingWrites.get(rootPath) === write) pendingWrites.delete(rootPath);
  };
  void write.then(clear, clear);
  return write;
}
