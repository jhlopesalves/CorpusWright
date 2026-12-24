import { invoke } from "../../app/system-ipc";
import { state } from "../../app/state";
import type { PreparationBlock } from "../../generated/PreparationBlock";
import { effectiveCleaningConfig } from "../prepare/cleaning/effective-config";
import { hasText } from "../prepare/screen/inspection";
import { initSettingsPanel } from "./panel";
import config from "../../../src-tauri/tauri.conf.json";

export function initSettings() {
  initSettingsPanel({ version: config.version, about: true, sample: async () => {
    const project = state.activeProject;
    const version = state.currentCorpusVersion;
    const source = state.projectSources.find(hasText);
    if (!project || !source) return null;
    const blocks = await invoke<PreparationBlock[]>("preparation_blocks_command", {
      corpusVersion: version, cleaningConfig: effectiveCleaningConfig(), sourcePath: source.path, ranges: [],
    });
    if (state.activeProject !== project || state.currentCorpusVersion !== version) return null;
    const text = blocks.flatMap(block => block.kind === "changed" ? block.was : block.lines).join(" ").replace(/\s+/g," ").trim();
    return { text: text.match(/[^.!?]+[.!?](?=\s|$)/)?.[0].trim() ?? text.slice(0,160), language: project.language ?? "und" };
  }});
}
