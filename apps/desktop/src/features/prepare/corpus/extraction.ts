import { state, type ActiveProject } from "../../../app/state";
import { dom } from "../../../app/dom";
import type { CleaningConfig } from "../../../generated/CleaningConfig";
import type { PdfOcrQuality } from "../../../generated/PdfOcrQuality";
import type { ProjectSourcePdfProfile } from "../../../generated/ProjectSourcePdfProfile";
import { invoke, listen, type UnlistenFn } from "../ipc";
import { number, plural } from "../screen/view";

interface Progress {
  currentFile: string;
  currentFileIndex: number;
  totalFiles: number;
  currentPage: number;
  totalPages: number | null;
  method: string;
  status: string;
  estimatedRemainingMs: number | null;
  latestWarning: string | null;
}
interface PublishedSource {
  rootPath: string;
  sourcePath: string;
  failed: boolean;
  warnings: number;
}
interface BatchExtraction {
  total: number;
  run: () => Promise<{ extracted: number; failures: string[] }>;
  event: string;
}
interface Job {
  project: ActiveProject;
  paths: Set<string>;
  total: number;
  completed: number;
  warnings: number;
  failed: number;
  cancelled: boolean;
  invoked: boolean;
  start: number;
  dirty: boolean;
  refresh: () => Promise<void>;
  refreshing: Promise<void> | null;
  refreshError: unknown;
  done: Promise<void>;
}
let active: Job | null = null;

export const extractionActive = () => active !== null;
export const pendingExtractionPaths = () => new Set(active?.paths);
const key = (path: string) => {
  const slash = path.replace(/\\/g, "/");
  return /^[a-z]:/i.test(slash) ? slash.toLowerCase() : slash;
};
const change = () => window.dispatchEvent(new Event("corpuswright:extraction-changed"));
const panel = () => document.querySelector<HTMLElement>("#prep-extraction")!;

function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
}

function show(job: Job, progress?: Progress) {
  if (active !== job || state.activeProject !== job.project) return;
  const root = panel();
  root.hidden = false;
  root.querySelector<HTMLElement>(".pdf-run-title")!.textContent = job.cancelled ? "Cancelling extraction…" :
    progress ? `Extracting text: file ${number(progress.currentFileIndex)} of ${number(progress.totalFiles)}, page ${number(Math.max(1, progress.currentPage))} of ${progress.totalPages === null ? "?" : number(progress.totalPages)}` :
    `Preparing ${plural(job.total, "file")}…`;
  const remaining = progress?.estimatedRemainingMs;
  root.querySelector<HTMLElement>(".pdf-run-detail")!.textContent = progress
    ? `${progress.currentFile}. ${progress.method}. ${duration(Date.now() - job.start)} elapsed, ${remaining == null ? "remaining time unknown" : "about " + duration(remaining) + " remaining in this file"}.`
    : "";
  const warnings = root.querySelector<HTMLElement>(".pdf-run-warning")!;
  if (progress?.latestWarning) warnings.textContent = progress.latestWarning;
  const meter = root.querySelector<HTMLProgressElement>("progress")!;
  if (progress && progress.totalPages) meter.value = Math.min(1, (progress.currentFileIndex - 1 + progress.currentPage / progress.totalPages) / progress.totalFiles);
  else meter.removeAttribute("value");
  const button = root.querySelector<HTMLButtonElement>("button")!;
  button.textContent = "Cancel";
  button.disabled = job.cancelled;
}

function queueRefresh(job: Job) {
  job.dirty = true;
  if (job.refreshing) return;
  job.refreshing = (async () => {
    while (job.dirty && state.activeProject === job.project) {
      job.dirty = false;
      await job.refresh();
    }
  })().catch(error => { job.refreshError = error; }).finally(() => { job.refreshing = null; });
  // The final refresh also awaits this promise; avoid an unhandled rejection.
  void job.refreshing.catch(() => {});
}

export async function cancelExtraction(): Promise<void> {
  const job = active;
  if (!job || job.cancelled) return;
  job.cancelled = true;
  show(job);
  if (job.invoked) {
    try { await invoke("cancel_pdf_intake_materialization_command"); }
    catch (error) {
      job.cancelled = false;
      panel().querySelector<HTMLElement>(".pdf-run-warning")!.textContent = String(error);
      show(job);
    }
  }
}

export async function cancelAndWaitForExtraction(): Promise<void> {
  const job = active;
  if (!job) return;
  await cancelExtraction();
  await job.done;
}

export function initExtraction() {
  panel().querySelector("button")!.addEventListener("click", () => {
    if (active) void cancelExtraction();
    else panel().hidden = true;
  });
}

export function startExtraction(project: ActiveProject, paths: string[], cleaningConfig: CleaningConfig,
  profileOverride: ProjectSourcePdfProfile | null, ocrQuality: PdfOcrQuality, refresh: () => Promise<void>, batch?: BatchExtraction): Promise<void> {
  if (active || !paths.length || state.activeProject !== project) return Promise.resolve();
  const job: Job = {
    project, paths: new Set(paths), total: batch?.total ?? paths.length, completed: 0, warnings: 0, failed: 0,
    cancelled: false, invoked: false, start: Date.now(), dirty: false, refresh, refreshing: null, refreshError: null, done: Promise.resolve(),
  };
  active = job;
  panel().querySelector<HTMLElement>(".pdf-run-warning")!.textContent = "";
  show(job);
  change();
  job.done = (async () => {
    const unlisten: UnlistenFn[] = [];
    let error: unknown = null;
    let failures: string[] = [];
    try {
      unlisten.push(await listen<Progress>("pdf-intake-materialization-progress", ({ payload }) => {
        if (!job.cancelled) show(job, payload);
      }));
      unlisten.push(await listen<PublishedSource>("pdf-intake-source-ready", ({ payload }) => {
        if (active !== job || key(payload.rootPath) !== key(project.rootPath)) return;
        const path = [...job.paths].find(path => key(path) === key(payload.sourcePath));
        if (!path) return;
        job.paths.delete(path);
        if (payload.failed) job.failed++;
        else { job.completed++; if (payload.warnings) job.warnings++; }
        queueRefresh(job);
        change();
      }));
      if (batch) unlisten.push(await listen<{ completed: number; total: number; file_name: string; extracted: number; failed: number }>(batch.event, ({payload}) => {
        if (active !== job || state.activeProject !== project) return;
        job.completed = payload.extracted;
        job.failed = payload.failed;
        if (!job.cancelled) {
          show(job);
          panel().querySelector<HTMLElement>(".pdf-run-title")!.textContent = `Extracting text: ${number(payload.completed)} of ${number(payload.total)} files.`;
          panel().querySelector<HTMLElement>(".pdf-run-detail")!.textContent = payload.file_name;
          panel().querySelector<HTMLProgressElement>("progress")!.value = payload.completed / Math.max(1, payload.total);
        }
      }));
      if (!job.cancelled) {
        job.invoked = true;
        if (batch) {
          const summary = await batch.run();
          job.completed = summary.extracted;
          job.failed = summary.failures.length;
          failures = summary.failures;
        } else await invoke("prepare_project_pdf_sources_command", {
          rootPath: project.rootPath, paths, cleaningConfig, profileOverride, ocrQuality,
        });
        // A final inventory read is authoritative even if a progress event was delayed.
      }
    } catch (reason) { error = reason; }
    finally {
      unlisten.forEach(stop => stop());
      try {
        if (job.invoked) {
          queueRefresh(job);
          await job.refreshing;
          if (job.refreshError) error ??= job.refreshError;
        }
      } catch (reason) { error ??= reason; }
      if (active !== job) return;
      active = null;
      change();
      if (state.activeProject !== project) return;
      const root = panel();
      const cancelled = job.cancelled && (error === null || /cancelled/i.test(String(error)));
      const message = cancelled ? `Extraction cancelled. ${number(job.completed)} of ${number(job.total)} files extracted.`
        : error ? `Extraction stopped. ${number(job.completed)} of ${number(job.total)} files extracted. ${String(error)}`
        : `Text extracted from ${plural(batch ? job.completed : job.total, "file")}.${job.failed ? " " + plural(job.failed, "file") + " failed." : ""}${job.warnings ? " " + number(job.warnings) + " with warnings." : ""}`;
      root.querySelector<HTMLElement>(".pdf-run-title")!.textContent = message;
      // The summary counts the warnings, which stay with each text.
      for (const line of [".pdf-run-detail", ".pdf-run-warning"]) root.querySelector<HTMLElement>(line)!.textContent = "";
      if (failures.length) root.querySelector<HTMLElement>(".pdf-run-warning")!.textContent = failures.join("\n");
      root.querySelector<HTMLProgressElement>("progress")!.hidden = true;
      const button = root.querySelector<HTMLButtonElement>("button")!;
      button.textContent = "Close";
      button.disabled = false;
      dom.statusBar.textContent = message;
    }
  })();
  panel().querySelector<HTMLProgressElement>("progress")!.hidden = false;
  return job.done;
}
