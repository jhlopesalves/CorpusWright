/**
 * Coordinates processed-corpus export and progress presentation.
 *
 * The backend owns file production and manifest provenance; this controller owns destination
 * selection, the active cleaning snapshot, and user-visible completion state.
 */
import { invoke, listen, open, type UnlistenFn } from "./ipc";

import { setDisabled } from "../../app/availability";
import { dom } from "../../app/dom";
import { state } from "../../app/state";
import { inBrowser } from "../../app/surface";
import { effectiveCleaningConfig } from "./cleaning/effective-config";
import { sanitizeFolderName } from "../project/folder-name";
import type { ExportReport } from "../../generated/ExportReport.js";

export async function exportProcessedCorpus(): Promise<void> {
  const fileCount = state.projectCorpusFileCount;
  if (fileCount === 0) {
    dom.statusBar.textContent = "No files loaded. Open a corpus before saving.";
    return;
  }

  // A browser has no folder to choose, and gives the export as one file.
  const selected = inBrowser() ? "" : await open({
    directory: true,
    multiple: false,
    defaultPath: state.currentCorpusRoot ? state.currentCorpusRoot : undefined,
  });
  if (selected === null || Array.isArray(selected)) {
    dom.statusBar.textContent = "Export cancelled.";
    return;
  }

  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  let corpusName = "";
  if (inBrowser()) {
    corpusName = sanitizeFolderName(state.activeProject?.name ?? "");
  } else if (state.currentCorpusRoot) {
    const parts = state.currentCorpusRoot.replace(/\\/g, "/").split("/");
    const basename = parts[parts.length - 1] || "";
    corpusName = sanitizeFolderName(basename);
  }
  const exportDirName = corpusName
    ? `${corpusName}_corpuswright_processed_${timestamp}`
    : `CorpusWright_processed_${timestamp}`;
  const separator = selected.includes("\\") ? "\\" : "/";
  const targetDir = inBrowser() ? exportDirName
    : `${selected}${selected.endsWith(separator) ? "" : separator}${exportDirName}`;
  const target = inBrowser() ? `${exportDirName}.zip` : targetDir;

  // The desktop asks for a folder each time. Here a second request would have nothing to ask.
  if (inBrowser()) setDisabled(dom.menuSaveCorpus, true);
  dom.statusBar.textContent = "Exporting cleaned corpus… 0%";
  document.body.classList.add("is-exporting");

  await new Promise(requestAnimationFrame);
  await new Promise(resolve => setTimeout(resolve, 50));

  let unlisten: UnlistenFn | null = null;
  try {
    unlisten = await listen<{ current: number; total: number; current_file: string }>("export-progress", (event) => {
      const { current, total, current_file } = event.payload;
      const pct = Math.round((current / total) * 100);
      dom.statusBar.textContent = `Exporting… ${pct}% (${current}/${total}) – ${current_file}`;
    });

    const myVersion = state.currentCorpusVersion;
    const report: ExportReport = await invoke("export_corpus_command", {
      indices: null,
      corpusVersion: myVersion,
      outputDir: targetDir,
      cleaningConfig: effectiveCleaningConfig()
    });

    if (myVersion !== state.currentCorpusVersion) return;

    dom.statusBar.textContent = `Cleaned-corpus export: ${report.files_exported} files written to ${target}`;
  } catch (error) {
    if (/cancelled/i.test(String(error))) {
      dom.statusBar.textContent = "Export cancelled.";
      return;
    }
    dom.statusBar.textContent = `Save error: ${error}`;
    console.error("Save error", error);
  } finally {
    if (unlisten) unlisten();
    setDisabled(dom.menuSaveCorpus, false);
    document.body.classList.remove("is-exporting");
  }
}

export function initExport(): void {
  dom.menuSaveCorpus.addEventListener("click", exportProcessedCorpus);
}
