/** Files of the visitor's computer, on their way to the engine. */
import { askProject } from "./workers";

export interface ChosenFile { file: File; path: string }

const SUPPORTED = /\.(txt|html?|docx)$/i;

let batches = 0;

/** Bring files into the memory of the project worker. Null when none of them can be opened. */
export async function stageFiles(
  items: readonly ChosenFile[],
): Promise<{ paths: string[]; folders: string[]; root: string } | null> {
  const chosen = items
    .map(({ file, path }) => ({ file, path: path.replace(/\\/g, "/").replace(/^\/+/, "") }))
    .filter(({ path }) => path && !path.split("/").includes(".."));
  const supported = chosen.filter(({ path }) => SUPPORTED.test(path));
  if (supported.length === 0) return null;

  const batch = `batch-${++batches}`;
  const root = `/intake/${batch}`;
  const packed: Array<{ path: string; bytes: ArrayBuffer }> = [];
  for (const { file, path } of supported) {
    try {
      packed.push({ path, bytes: await file.arrayBuffer() });
    } catch {
      throw Error(`${path} could not be read. No file was opened.`);
    }
  }
  await askProject({ kind: "stage", batch, files: packed }, packed.map(({ bytes }) => bytes));
  const folders = new Set(supported.filter(({ path }) => path.includes("/")).map(({ path }) => path.split("/")[0]));
  return { root, paths: supported.map(({ path }) => `${root}/${path}`), folders: [...folders].map((name) => `${root}/${name}`) };
}
