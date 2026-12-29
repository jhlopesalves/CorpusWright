import { ipcRejection } from "../app/ipc-error";
let worker: Worker | null = null;
let next = 0;
const requests = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>();
/** The names of the subcorpora of a built-in corpus, by folder. The engine knows only the folders. */
let subcorpora: ReadonlyMap<string, string> = new Map();
export function nameSubcorpora(names: ReadonlyMap<string, string>): void { subcorpora = names; }
const named = (groups: Array<{ name: string | null }>) => groups.map(group => ({...group,name:subcorpora.get(group.name ?? "") ?? group.name}));
function connect(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./worker.ts", import.meta.url), {type:"module"});
    worker.onmessage = ({data}: MessageEvent<{id:number; answer?:unknown; error?:string}>) => {
      const pending = requests.get(data.id);
      if (!pending) return;
      requests.delete(data.id);
      if (data.error !== undefined) pending.reject(ipcRejection(data.error));
      else pending.resolve(data.answer);
    };
    worker.onerror = () => { for (const pending of requests.values()) pending.reject(Error("The analysis worker stopped.")); requests.clear(); };
  }
  return worker;
}
export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (command === "save_svg_file_command") {
    // Same file-name and document content contract as the desktop SAVE command.
    const { svg, suggestedName, contents, path } = args ?? {};
    // The workbench is embedded in a same-origin frame. Firefox and WebKit
    // treat a blob navigation inside the frame as a frame-src violation.
    // Download from the containing document instead, without changing CSP.
    const target = window.parent as Window & typeof globalThis;
    const url = target.URL.createObjectURL(new target.Blob(
      [String(svg ?? contents ?? args?.content ?? "")], {type:"image/svg+xml"},
    ));
    const anchor = target.document.createElement("a");
    anchor.href = url;
    anchor.download = String(suggestedName ?? path ?? "corpuswright.svg");
    target.document.body.append(anchor);
    anchor.click();
    target.setTimeout(() => {
      anchor.remove();
      target.URL.revokeObjectURL(url);
    }, 1000);
    return undefined as T;
  }
  if (command.startsWith("cancel_") && command !== "cancel_keyness_command") return undefined as T;
  const id = ++next;
  return new Promise<T>((resolve,reject) => {
    requests.set(id,{resolve:value=>resolve((command==="query_document_groups_command"?named(value as Array<{name:string|null}>):value) as T),reject});
    const bytes = args?.bytes;
    const transfers: ArrayBuffer[] = bytes instanceof ArrayBuffer ? [bytes] : [];
    if(args?.lemmas instanceof ArrayBuffer) transfers.push(args.lemmas);
    if(command==="loadFiles") for(const file of args?.files as Array<{bytes:ArrayBuffer}>)transfers.push(file.bytes);
    connect().postMessage({id,command,args:args??{}}, transfers);
  });
}
export type UnlistenFn = () => void;
export async function listen<T>(_event: string, _handler: (event: { payload: T }) => void): Promise<UnlistenFn> { return () => {}; }
export async function getVersion(): Promise<string> { return "0.1.0"; }
export async function open(): Promise<null> { return null; }
export async function save(options?: { defaultPath?: string }): Promise<string> { return options?.defaultPath ?? "corpuswright.svg"; }
export async function openUrl(address: string): Promise<void> {
  const url = new URL(address, location.href);
  if (url.protocol === "https:" || url.protocol === "http:") window.open(url.href,"_blank","noopener,noreferrer");
}

export async function saveAnalysisResult(file: import("../features/result-export/types").ResultFile,
  format: import("../features/result-export/types").ExportFormat, signal: AbortSignal): Promise<boolean> {
  const { webResult } = await import("../features/result-export/web-writer");
  const actual = format === "csv" ? "zip" : format;
  const bytes = await webResult(file, actual, signal);
  signal.throwIfAborted();
  const target = window.parent as Window & typeof globalThis;
  const url = target.URL.createObjectURL(new target.Blob([bytes], { type: "application/octet-stream" }));
  const anchor = target.document.createElement("a");
  anchor.href = url;
  anchor.download = file.name + "." + actual;
  target.document.body.append(anchor);
  anchor.click();
  target.setTimeout(() => { anchor.remove(); target.URL.revokeObjectURL(url); }, 60_000);
  return true;
}
