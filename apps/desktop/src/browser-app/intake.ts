/** Files of the visitor's computer: what can be opened, how much of it, and what is left out. */
import { dom } from "../app/dom";
import { state } from "../app/state";
import { projectFolder, projectIdFromRoot, type Usage } from "./messages";
import { showNotOpened, showWork } from "./notices";
import { parts } from "./work";
import { askProject } from "./workers";

export interface ChosenFile { file: File; path: string }

/** The same amount of text as in the Playground. */
export const MOST_BYTES = 30_000_000;
export const MOST_FILES = 5_000;

const SUPPORTED = /\.(txt|html?|docx)$/i;
const PDF = /\.pdf$/i;

let batches = 0;

const megabytes = (bytes: number) => `${(bytes / 1e6).toLocaleString("en-GB", { maximumFractionDigits: 1 })} MB`;
const files = (count: number) => `${count.toLocaleString("en-GB")} ${count === 1 ? "file" : "files"}`;

/** What is there already: the files of the open project, or those chosen for a new one. */
function present(): Promise<Usage> {
  const starting = !dom.welcomeScreen.classList.contains("hidden");
  const id = state.activeProject && projectIdFromRoot(state.activeProject.rootPath);
  const folder = starting || !id ? "/intake" : `${projectFolder(id)}/sources`;
  return askProject<Usage>({ kind: "usage", folder });
}

/** Say the limit and what was chosen, before anything is read. */
async function checkSize(chosen: readonly ChosenFile[]): Promise<void> {
  const before = await present();
  let bytes = 0;
  // Chromium asks the disk for the size of each file.
  for (const [, part] of parts(chosen)) {
    for (const { file } of part) bytes += file.size;
    await new Promise((resolve) => setTimeout(resolve));
  }
  if (before.bytes + bytes <= MOST_BYTES && before.files + chosen.length <= MOST_FILES) return;
  const already = before.files > 0 ? ` The project has ${files(before.files)} with ${megabytes(before.bytes)}.` : "";
  throw Error(`The selection exceeds the limit of ${megabytes(MOST_BYTES)} or ${files(MOST_FILES)}: `
    + `${files(chosen.length)}, ${megabytes(bytes)}.${already}`);
}

/** The person left the files that were being read. */
export class ReadingCancelled extends Error {}

/** Bring files into the memory of the project worker. Null when none of them can be opened. */
export async function stageFiles(
  items: readonly ChosenFile[],
): Promise<{ paths: string[]; folders: string[]; root: string } | null> {
  const chosen = items
    .map(({ file, path }) => ({ file, path: path.replace(/\\/g, "/").replace(/^\/+/, "") }))
    .filter(({ path }) => path && !path.split("/").includes(".."));
  const supported = chosen.filter(({ path }) => SUPPORTED.test(path));
  await checkSize(supported);
  const others = chosen.filter(({ path }) => !SUPPORTED.test(path)).map(({ path }) => path);
  showNotOpened(others.filter((path) => PDF.test(path)), others.filter((path) => !PDF.test(path)));
  if (supported.length === 0) return null;

  const batch = `batch-${++batches}`;
  const root = `/intake/${batch}`;
  let left = false;
  const shown = showWork("Opening files", () => { left = true; });
  try {
    for (const [at, part] of parts(supported)) {
      const packed: Array<{ path: string; bytes: ArrayBuffer }> = [];
      for (const { file, path } of part) {
        shown.at(at + packed.length, supported.length);
        try {
          packed.push({ path, bytes: await file.arrayBuffer() });
        } catch {
          throw Error(`${path} could not be read. No file was opened.`);
        }
        if (left) throw new ReadingCancelled();
      }
      await askProject({ kind: "stage", batch, files: packed }, packed.map(({ bytes }) => bytes));
    }
  } catch (error) {
    await askProject({ kind: "clearIntake", folder: root });
    throw error;
  } finally {
    shown.end();
  }
  const folders = new Set(supported.filter(({ path }) => path.includes("/")).map(({ path }) => path.split("/")[0]));
  return { root, paths: supported.map(({ path }) => `${root}/${path}`), folders: [...folders].map((name) => `${root}/${name}`) };
}

/** A file of settings goes the way of the others to the engine, which reads and checks it. */
export async function stageSettings(file: File): Promise<string> {
  const batch = `settings-${++batches}`;
  const bytes = await file.arrayBuffer();
  await askProject({ kind: "stage", batch, files: [{ path: file.name, bytes }] }, [bytes]);
  return `/intake/${batch}/${file.name}`;
}

async function readEntry(entry: FileSystemEntry): Promise<ChosenFile[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    return [{ file, path: entry.fullPath.replace(/^\/+/, "") || file.name }];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  // A folder is read in parts, and the last part is empty.
  for (;;) {
    const part = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (part.length === 0) break;
    children.push(...part);
  }
  return (await Promise.all(children.map(readEntry))).flat();
}

export async function droppedFiles(transfer: DataTransfer): Promise<ChosenFile[]> {
  const loose = Array.from(transfer.files, (file) => ({ file, path: file.name }));
  const entries = Array.from(transfer.items)
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  if (entries.length === 0) return loose;
  try {
    return (await Promise.all(entries.map(readEntry))).flat();
  } catch {
    throw Error("The dropped files could not be read.");
  }
}
