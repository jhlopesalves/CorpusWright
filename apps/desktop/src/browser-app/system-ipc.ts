/** The door between the application and the browser, in the place of the one to the desktop. */
import config from "../../src-tauri/tauri.conf.json";
import type { ProjectHost } from "../app/project-host";
import { createBrowserProjectHost } from "./host";
import { ReadingCancelled, stageFiles, stageSettings } from "./intake";
import { EXPORT_COMMAND, FILES_COMMAND, FOLDER_COMMAND, addFiles, exportArchive } from "./long-work";
import { choose, download } from "./transfer";
import { invoke as ask, subscribe } from "./workers";

export type { BrowserProjectRecord, ProjectHost } from "../app/project-host";
export type UnlistenFn = () => void;

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (command === "save_svg_file_command") {
    const { svg, suggestedName, contents, content, path } = args ?? {};
    download(String(svg ?? contents ?? content ?? ""), String(suggestedName ?? path ?? "corpuswright.svg"), "image/svg+xml");
    return undefined as T;
  }
  if (command === "save_config_file_command") {
    download(String(args?.content ?? ""), String(args?.path), "application/json");
    return undefined as T;
  }
  if (command === EXPORT_COMMAND) {
    const { archive, ...report } = await exportArchive(args ?? {});
    download(archive, `${args?.outputDir}.zip`, "application/zip");
    return report as T;
  }
  if (command === FILES_COMMAND || command === FOLDER_COMMAND) return addFiles(() => ask<T>(command, args));
  return ask<T>(command, args);
}

export async function listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<UnlistenFn> {
  return subscribe(event, handler as (event: { payload: unknown }) => void);
}

export interface OpenDialogOptions {
  directory?: boolean;
  multiple?: boolean;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

const wantsSettings = ({ filters }: OpenDialogOptions) =>
  filters?.some(({ extensions }) => extensions.includes("json")) === true;

export async function open(options: OpenDialogOptions = {}): Promise<string | string[] | null> {
  const files = await choose({
    accept: wantsSettings(options) ? ".json" : ".txt,.html,.htm,.docx",
    directory: options.directory,
    multiple: options.directory === true || options.multiple !== false,
  });
  if (files.length === 0) return null;
  if (wantsSettings(options)) return stageSettings(files[0]);
  const chosen = files.map((file) => ({ file, path: file.webkitRelativePath || file.name }));
  const staged = await stageFiles(chosen).catch((error: unknown) => {
    if (error instanceof ReadingCancelled) return "cancelled" as const;
    throw error;
  });
  if (staged === "cancelled") return null;
  if (!staged) throw Error("No file was opened.");
  if (options.directory) return staged.folders[0] ?? staged.root;
  return options.multiple === false ? staged.paths[0] : staged.paths;
}

export async function save(options?: { defaultPath?: string; filters?: OpenDialogOptions["filters"] }): Promise<string | null> {
  return options?.defaultPath ?? null;
}

export async function getVersion(): Promise<string> {
  return config.version;
}

export async function openUrl(address: string): Promise<void> {
  const url = new URL(address, location.href);
  if (url.protocol === "https:" || url.protocol === "http:") {
    window.open(url.href, "_blank", "noopener,noreferrer");
  }
}

export const projectHost: ProjectHost = createBrowserProjectHost();

export async function saveAnalysisResult(file: import("../features/result-export/types").ResultFile,
  format: import("../features/result-export/types").ExportFormat, signal: AbortSignal): Promise<boolean> {
  const { webResult } = await import("../features/result-export/web-writer");
  const actual = format === "csv" ? "zip" : format;
  const bytes = await webResult(file, actual, signal);
  signal.throwIfAborted();
  download(bytes, file.name + "." + actual, "application/octet-stream");
  return true;
}
