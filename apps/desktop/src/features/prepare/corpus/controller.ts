/** Coordinates project-source import and extraction without replacing the active workbench. */
import { invoke, listen, open } from "../ipc";
import { dom } from "../../../app/dom";
import { refreshAnalyseWorkbench } from "../../analyse/workbench";
import { state } from "../../../app/state";
import {
  fastImportFilesToActiveProject, fastImportFolderToActiveProject,
  clearProjectSourceSelection, loadProjectSourcesForActiveProject,
  selectedProjectSources,
  type ProjectSourceFastImportResult,
} from "../sources";
import type { PdfOcrQuality } from "../../../generated/PdfOcrQuality";
import type { PdfAuditResult } from "../../../generated/PdfAuditResult";
import type { ProjectSourcePdfProfile } from "../../../generated/ProjectSourcePdfProfile";
import type { ProjectCorpusLoadResult } from "./types";
import { effectiveCleaningConfig } from "../cleaning/effective-config";
import { showPdfDialogue } from "./pdf-dialog";
import { extractionActive, initExtraction, startExtraction } from "./extraction";

let decisionPending = false;

export function clearStateForLoad(): void {
  state.currentCorpusVersion = 0;
  state.projectCorpusFileCount = 0;
  clearProjectSourceSelection();
  state.currentCorpusRoot = null;
}

interface ProjectSourceImportProgress {
  current: number;
  total: number;
  status: "scanning" | "registering";
}

async function withProjectSourceImportProgress<T>(work: () => Promise<T>): Promise<T> {
  const unlisten = await listen<ProjectSourceImportProgress>(
    "project-source-import-progress",
    ({ payload }) => {
      dom.statusBar.textContent = payload.status === "scanning"
        ? "Scanning source folder…"
        : `Registering sources: ${payload.current.toLocaleString()} / ${payload.total.toLocaleString()}`;
    },
  );
  try {
    return await work();
  } finally {
    unlisten();
  }
}

function fastImportCompletionMessage(result: ProjectSourceFastImportResult): string {
  const sourceLabel = `${result.addedCount.toLocaleString()} source${result.addedCount === 1 ? "" : "s"}`;
  const details: string[] = [];
  if (result.duplicateCount > 0) {
    details.push(`${result.duplicateCount.toLocaleString()} duplicate${result.duplicateCount === 1 ? "" : "s"} skipped`);
  }
  if (result.ignoredCount > 0) {
    details.push(`${result.ignoredCount.toLocaleString()} unsupported file${result.ignoredCount === 1 ? "" : "s"} ignored`);
  }
  return details.length > 0
    ? `Imported ${sourceLabel}; ${details.join(", ")}.`
    : `Imported ${sourceLabel}.`;
}


export async function loadCorpusFromProjectSources(preserveSelection = false): Promise<void> {
  const project = state.activeProject;
  if (!project) {
    return;
  }

  const sourceSummary = state.projectSourceSummary;
  if (!sourceSummary || sourceSummary.loadable_count === 0) {
    clearStateForLoad();
    window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
    dom.statusBar.textContent = (sourceSummary?.total_count ?? 0) === 0
      ? "This project has no source files yet."
      : "This project has no processable source files.";
    return;
  }

  try {
    dom.statusBar.textContent = "Loading project sources…";
    if (!preserveSelection) clearStateForLoad();

    const result = await invoke<ProjectCorpusLoadResult>("load_project_source_records_command", {
      rootPath: project.rootPath,
    });
    if (state.activeProject !== project) return;

    state.currentCorpusVersion = result.corpusVersion;
    state.currentCorpusRoot = result.summary.root;
    state.projectCorpusFileCount = result.recordCount;
    window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
    dom.statusBar.textContent = `Loaded ${result.recordCount.toLocaleString()} project sources.`;
    refreshAnalyseWorkbench();
  } catch (error) {
    dom.statusBar.textContent = `Error loading project sources: ${error}`;
    console.error(error);
    if (preserveSelection) throw error;
  }
}

async function registerPaths(paths: string[], fast: () => Promise<ProjectSourceFastImportResult | null>) {
  const project = state.activeProject;
  if (!project || extractionActive() || decisionPending) return;
  decisionPending = true;
  try {
    dom.statusBar.textContent = "Inspecting selected source files…";
    const result = await withProjectSourceImportProgress(fast);
    if (state.activeProject !== project || !result) return;
    if (result.imported) {
      window.dispatchEvent(new Event(result.requiresPdfHandling ? "corpuswright:files-open" : "corpuswright:texts-open"));
      await loadProjectSourcesForActiveProject(0);
      await loadCorpusFromProjectSources();
      dom.statusBar.textContent = fastImportCompletionMessage(result);
      return;
    }
    // Compatibility with an older native command that only identifies PDF input.
    const update = await invoke<import("../../../generated/FileRegistration").FileRegistration>("register_project_files_command", { rootPath: project.rootPath, paths });
    if (state.activeProject !== project) return;
    window.dispatchEvent(new Event("corpuswright:files-open"));
    await loadProjectSourcesForActiveProject(0);
    await loadCorpusFromProjectSources();
    dom.statusBar.textContent = fastImportCompletionMessage({ imported: true, requiresPdfHandling: true, addedCount: update.added_count, duplicateCount: update.duplicate_count, ignoredCount: update.ignored_count });
  } catch (error) {
    dom.statusBar.textContent = `Error importing source files: ${error}`;
    console.error(error);
  } finally { decisionPending = false; }
}
export async function registerFilesForActiveProject(selected: string[]): Promise<void> {
  return registerPaths(selected, () => fastImportFilesToActiveProject(selected));
}
export async function registerFolderForActiveProject(selected: string): Promise<void> {
  return registerPaths([selected], () => fastImportFolderToActiveProject(selected));
}

export async function openDirectoryFromPicker(): Promise<void> {
  const selected = await open({
    directory: true,
    multiple: false,
  });
  if (selected === null || Array.isArray(selected)) {
    dom.statusBar.textContent = "Open directory cancelled.";
    return;
  }

  await registerFolderForActiveProject(selected);
}

export async function openFilesFromPicker(): Promise<void> {
  const selected = await open({
    multiple: true,
    filters: [{ name: "Supported Documents", extensions: ["txt", "html", "htm", "docx", "pdf"] }]
  });
  if (selected === null || !Array.isArray(selected)) {
    dom.statusBar.textContent = "Open files cancelled.";
    return;
  }

  await registerFilesForActiveProject(selected);
}

export async function extractProjectPdfSources(paths: string[], profile: ProjectSourcePdfProfile | null = null,
  quality: PdfOcrQuality = "Balanced"): Promise<void> {
  const project = state.activeProject;
  if (!project) return;
  await startExtraction(project, paths, effectiveCleaningConfig(), profile, quality, async () => {
    if (state.activeProject !== project) return;
    await loadProjectSourcesForActiveProject(0);
    if (state.activeProject === project) await loadCorpusFromProjectSources(true);
  });
}

export async function openSourcePdfHandlingDialog(_mode: "re-extract" | "change-handling"): Promise<void> {
  const project = state.activeProject;
  if (!project || extractionActive() || decisionPending) return;
  const selected = selectedProjectSources().filter(source => source.kind === "pdf");
  if (!selected.length) return;
  decisionPending = true;
  const paths = selected.map(source => source.path);
  try {
    dom.statusBar.textContent = "Checking selected PDFs…";
    const audits = await invoke<PdfAuditResult[]>("audit_pdf_files_command", { paths });
    if (state.activeProject !== project) return;
    const choice = await showPdfDialogue({ candidates: selected, duplicate_count: 0, ignored_count: 0 },
      audits);
    if (!choice || state.activeProject !== project) {
      dom.statusBar.textContent = "Action cancelled.";
      return;
    }
    if (choice.pdfHandlingOverrides.length) {
      await invoke("update_project_source_pdf_handling_command", {
        rootPath: project.rootPath, overrides: choice.pdfHandlingOverrides,
      });
      if (state.activeProject !== project) return;
      await loadProjectSourcesForActiveProject(0);
      await loadCorpusFromProjectSources(true);
    }
    if (choice.extractTextNow) await extractProjectPdfSources(paths);
    else dom.statusBar.textContent = `Saved PDF handling for ${paths.length.toLocaleString()} files.`;
  } catch (error) {
    dom.statusBar.textContent = `PDF handling error: ${error}`;
  } finally { decisionPending = false; }
}

export function initCorpusHandlers(): void { initExtraction(); }
