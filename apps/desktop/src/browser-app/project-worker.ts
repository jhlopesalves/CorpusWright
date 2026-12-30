/**
 * The worker of the project: its files, its decisions and the text that is being read.
 *
 * It never calculates over the whole corpus, so that a decision is written as soon as it is made.
 * The worker of the calculations receives every change from here.
 */
import init, { BrowserAppWorkspace, type FileBytes } from "virtual:corpuswright-wasm";
import type { BrowserProjectRecord } from "../app/project-host";
import { PROJECT_LANGUAGE_UPGRADE_REQUIRED } from "../features/project/errors";
import { Claims } from "./claims";
import { Keeper } from "./keeper";
import {
  projectFolder,
  projectIdFromRoot,
  STORAGE_EVENT,
  IMPORT_CANCELLED,
  type CancelImport,
  type FileChange,
  type OpenedFile,
  type ProjectChange,
  type ProjectRequest,
  type StorageState,
  type WorkerAnswer,
} from "./messages";
import { listStored, loadStored, missingOf, removeStored, storeChanges } from "./storage";
import { failure } from "./failure";
import { nextTurn, parts, SLICE } from "./work";

const MANIFEST = ".corpuswright/project.json";
const OPEN_ELSEWHERE = "This project is already open in another tab. A project is open in one tab at a time.";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ProjectRequest | CancelImport>) => void) | null;
  postMessage(value: WorkerAnswer, transfer?: Transferable[]): void;
};

/** Reads a file at once. Only workers have it. */
declare class FileReaderSync {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}

const ready = init().then(() => new BrowserAppWorkspace());
const claims = new Claims();
/** The projects that this tab has open. There are two only while one takes the place of another. */
const open = new Set<string>();
/** The projects in memory that the storage has, or had. */
const stored = new Set<string>();
/** The projects that the worker of the calculations has for a moment, open or not. */
const lent = new Set<string>();

function filesBelow(engine: BrowserAppWorkspace, folder: string): string[] {
  return JSON.parse(engine.list_files(folder)) as string[];
}

function inMemory(engine: BrowserAppWorkspace, projectId: string): boolean {
  const manifest = `${projectFolder(projectId)}/${MANIFEST}`;
  return filesBelow(engine, manifest).length > 0;
}

/** What the start screen says of a project that is in memory. */
function describe(engine: BrowserAppWorkspace, projectId: string): BrowserProjectRecord {
  const rootPath = projectFolder(projectId);
  const usage = JSON.parse(engine.usage(rootPath)) as { files: number; bytes: number };
  let name = projectId;
  try {
    const manifest = JSON.parse(new TextDecoder().decode(engine.read_file(`${rootPath}/${MANIFEST}`))) as { name?: unknown };
    if (typeof manifest.name === "string") name = manifest.name;
  } catch { /* A project without a manifest that can be read keeps its number as its name. */ }
  return {
    id: projectId, name, rootPath, updatedAt: new Date().toISOString(),
    totalBytes: usage.bytes, fileCount: usage.files,
  };
}

function contents(engine: BrowserAppWorkspace, paths: readonly string[]): FileChange[] {
  return paths.map((path) => {
    try {
      return { path, bytes: engine.read_file(path) };
    } catch {
      return { path, bytes: null };
    }
  });
}

const keeper: Keeper = new Keeper({
  async store(projectId, paths) {
    const engine = await ready;
    await storeChanges(describe(engine, projectId), contents(engine, paths), stored.has(projectId));
    stored.add(projectId);
  },
  report: () => saidOfStorage(),
  kept(projectId) {
    if (!open.has(projectId)) void ready.then((engine) => drop(engine, projectId));
  },
});

/** False while the storage does not even list its projects. */
let listed = true;

function saidOfStorage(): void {
  const { state } = keeper;
  const status = state.status === "kept" && !listed ? "unavailable" : state.status;
  scope.postMessage({ event: STORAGE_EVENT, payload: { ...state, status } satisfies StorageState });
}

/** How often the page looks whether the storage still has the open project, in milliseconds. */
const LOOK = 5_000;
setInterval(() => {
  const kept = [...open].filter((projectId) => stored.has(projectId) && !keeper.state.erased.includes(projectId));
  if (kept.length === 0) return;
  missingOf(kept).then((missing) => {
    for (const projectId of missing) if (open.has(projectId)) keeper.lose(projectId);
  }).catch(() => undefined);
}, LOOK);

/** The page passes this on, and answers clicks between two parts of it. */
function tell({ files = [], dropped = [], decisions = false }: Partial<ProjectChange>): void {
  const some = [...parts(files)].map(([, part]) => part);
  if (some.length === 0) some.push([]);
  some.forEach((part, i) => scope.postMessage(
    { change: { files: part, dropped: i === 0 ? dropped : [], decisions: decisions && i === some.length - 1 } },
    part.flatMap(({ bytes }) => (bytes ? [bytes.buffer as ArrayBuffer] : [])),
  ));
}

/** Take a project out of memory and leave it to the other tabs, once the storage has all of it. */
function drop(engine: BrowserAppWorkspace, projectId: string): void {
  if (open.has(projectId) || lent.has(projectId) || keeper.holds(projectId)) return;
  stored.delete(projectId);
  engine.remove_tree_clean(projectFolder(projectId));
  tell({ dropped: [projectFolder(projectId)] });
  claims.release(projectId);
}

async function leave(engine: BrowserAppWorkspace, projectIds: Iterable<string>): Promise<void> {
  const left = [...projectIds];
  for (const projectId of left) open.delete(projectId);
  await keeper.settled();
  for (const projectId of left) drop(engine, projectId);
}

async function storedFiles(projectId: string): Promise<Array<{ path: string; bytes: Uint8Array }>> {
  const files = await loadStored(projectId).catch(() => {
    throw Error("The project could not be read from the browser's storage.");
  });
  if (files.length === 0) throw Error("The project is no longer in this browser.");
  return files;
}

/** Both workers have a project that is in memory. Any other one goes only to the calculations. */
async function lend(engine: BrowserAppWorkspace, projectId: string): Promise<void> {
  if (!inMemory(engine, projectId)) tell({ files: await storedFiles(projectId) });
  lent.add(projectId);
}

function takeBack(engine: BrowserAppWorkspace, projectId: string): void {
  if (!lent.delete(projectId)) return;
  if (inMemory(engine, projectId)) drop(engine, projectId);
  else tell({ dropped: [projectFolder(projectId)] });
}

async function enter(engine: BrowserAppWorkspace, projectId: string): Promise<void> {
  if (open.has(projectId)) return;
  if (!await claims.claim(projectId)) throw Error(OPEN_ELSEWHERE);
  try {
    if (!inMemory(engine, projectId)) {
      const files = await storedFiles(projectId);
      for (const { path, bytes } of files) engine.seed_file(path, bytes);
      tell({ files });
      stored.add(projectId);
    }
    open.add(projectId);
  } catch (error) {
    claims.release(projectId);
    throw error;
  }
}

const IMPORTS = new Set(["fast_import_project_source_files_command", "fast_import_project_source_folder_command", "extract_project_file_batches_command"]);
let imports = 0;
/** What is being brought in, and whether the person has left it. */
let importing: { left: boolean } | null = null;

/** Do work of the engine in slices, until it ends or the person leaves it. Then nothing stays of it. */
async function inSlices(engine: BrowserAppWorkspace, begin: (id: number) => void): Promise<unknown> {
  const id = ++imports;
  const running = { left: false };
  importing = running;
  try {
    begin(id);
    for (;;) {
      const until = performance.now() + SLICE;
      do {
        const answer = engine.step_work(id);
        if (answer !== undefined) return JSON.parse(answer);
      } while (performance.now() < until);
      for (const event of JSON.parse(engine.take_events()) as Array<{ event: string; payload: unknown }>) scope.postMessage(event);
      await nextTurn();
      if (!running.left) continue;
      engine.drop_work(id);
      throw Error(IMPORT_CANCELLED);
    }
  } finally {
    importing = null;
  }
}

/**
 * Bring files that were chosen into the folder of a project. The engine puts them back when this
 * does not end, and writes nothing before it does.
 */
function bringFiles(engine: BrowserAppWorkspace, command: string, args: Record<string, unknown>): Promise<unknown> {
  return inSlices(engine, (id) => { engine.begin_work(id, command, JSON.stringify(args), new Date().toISOString()); });
}

/**
 * Bring the project of a file into a new folder. The file is read a part at a time and checked, and
 * the projects that are there are not touched. The page opens the new one afterwards.
 */
async function openFile(engine: BrowserAppWorkspace, { file, limits }: Extract<ProjectRequest, { kind: "openFile" }>): Promise<OpenedFile> {
  const projectId = crypto.randomUUID();
  const rootPath = projectFolder(projectId);
  const reader = new FileReaderSync();
  let unread = false;
  const bytes: FileBytes = {
    size: file.size,
    read(from, length) {
      try {
        return new Uint8Array(reader.readAsArrayBuffer(file.slice(from, from + length)));
      } catch (error) {
        unread = true;
        throw error;
      }
    },
  };
  await claims.claim(projectId);
  let pdfFiles: string[];
  try {
    pdfFiles = await inSlices(engine, (id) => engine.begin_open_file(id, bytes, rootPath, limits.texts, limits.bytes)) as string[];
  } catch (error) {
    claims.release(projectId);
    throw unread ? Error(`${file.name} could not be read. The project was not opened.`) : error;
  }
  open.add(projectId);
  changed(engine);
  return { rootPath, pdfFiles };
}

/** Make a project with its first files. Before all of them are in it, there is no project. */
async function createProject(engine: BrowserAppWorkspace, request: { rootPath: string }, files: string[]): Promise<unknown> {
  const projectId = projectIdFromRoot(request.rootPath);
  if (!projectId) throw Error("The project has no folder.");
  await claims.claim(projectId);
  open.add(projectId);
  let project: unknown;
  try {
    project = JSON.parse(engine.command("create_corpus_project_command", JSON.stringify({ request }), new Date().toISOString()));
    if (files.length > 0) {
      await bringFiles(engine, "fast_import_project_source_files_command", { rootPath: request.rootPath, paths: files });
    }
  } catch (error) {
    engine.remove_tree_clean(projectFolder(projectId));
    await leave(engine, [projectId]);
    throw error;
  }
  changed(engine);
  await leave(engine, [...open].filter((other) => other !== projectId));
  return project;
}

const OPENING = new Set(["open_corpus_project_command", "upgrade_project_language_command"]);

async function run(engine: BrowserAppWorkspace, command: string, args: Record<string, unknown>): Promise<unknown> {
  const root = args.rootPath ?? args.path;
  const projectId = typeof root === "string" ? projectIdFromRoot(root) : null;
  const opened = projectId !== null && !open.has(projectId) && OPENING.has(command);
  if (projectId && OPENING.has(command)) await enter(engine, projectId);
  else if (projectId && !open.has(projectId)) throw Error("The project is not open.");

  let answer: unknown;
  try {
    answer = IMPORTS.has(command) ? await bringFiles(engine, command, args)
      : JSON.parse(engine.command(command, JSON.stringify(args), new Date().toISOString()));
  } catch (error) {
    // A project that asks for its language stays open for the answer.
    if (projectId && OPENING.has(command) && !String(error).includes(PROJECT_LANGUAGE_UPGRADE_REQUIRED)) {
      await leave(engine, [projectId]);
    }
    throw error;
  } finally {
    // A file of settings is read once.
    if (command === "read_config_file_command") engine.remove_tree_clean(String(args.path).replace(/\/[^/]*$/, ""));
  }
  // The files of texts that were removed stay until the project is closed, to be restored.
  if (opened) engine.remove_files_left(projectFolder(projectId));
  changed(engine);
  if (command === "clear_corpus_command") await leave(engine, open);
  else if (projectId && OPENING.has(command)) {
    await leave(engine, [...open].filter((other) => other !== projectId));
  }
  return answer;
}

/** Pass on what the last command changed, and have it written. */
function changed(engine: BrowserAppWorkspace): void {
  const events = JSON.parse(engine.take_events()) as Array<{ event: string; payload: unknown }>;
  const dirty = (JSON.parse(engine.take_dirty_paths()) as Array<{ path: string }>).map(({ path }) => path);
  const decisions = events.some(({ event }) => event === "prepare-exclusions-changed");
  if (dirty.length > 0 || decisions) tell({ files: contents(engine, dirty), decisions });
  if (dirty.length > 0) {
    keeper.note(dirty);
    void keeper.flush();
  }
  for (const event of events) scope.postMessage(event);
}

async function listProjects(engine: BrowserAppWorkspace): Promise<BrowserProjectRecord[]> {
  let records: BrowserProjectRecord[] = [];
  const before = listed;
  try {
    records = await listStored();
    listed = true;
  } catch {
    listed = false;
  }
  if (listed !== before) saidOfStorage();
  // A project that the storage does not have is still in memory.
  const { refused, erased } = keeper.state;
  const held = [...keeper.held()].map((projectId) => ({
    ...describe(engine, projectId), kept: !refused.includes(projectId) && !erased.includes(projectId),
  }));
  const ids = new Set(held.map(({ id }) => id));
  return [...held, ...records.filter(({ id }) => !ids.has(id))]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function removeProject(engine: BrowserAppWorkspace, projectId: string): Promise<void> {
  if (!await claims.claim(projectId)) {
    throw Error("This project is open in another tab. It was not removed.");
  }
  await keeper.settled();
  try {
    await removeStored(projectId);
  } catch {
    if (!open.has(projectId) && !keeper.holds(projectId)) claims.release(projectId);
    throw Error("The storage of the browser refused the removal. The project was not removed.");
  }
  keeper.forget(projectId);
  open.delete(projectId);
  drop(engine, projectId);
}

async function answer(request: ProjectRequest): Promise<unknown> {
  const engine = await ready;
  switch (request.kind) {
    case "stage":
      for (const { path, bytes } of request.files) {
        engine.seed_file(`/intake/${request.batch}/${path}`, new Uint8Array(bytes));
      }
      return null;
    case "clearIntake":
      engine.remove_tree_clean(request.folder ?? "/intake");
      return null;
    case "usage": return JSON.parse(engine.usage(request.folder));
    case "list": return listProjects(engine);
    case "remove": return removeProject(engine, request.projectId);
    case "openFile": return openFile(engine, request);
    case "lend": return lend(engine, request.projectId);
    case "takeBack": return takeBack(engine, request.projectId);
    case "create": return createProject(engine, request.request, request.files);
    case "command": return run(engine, request.command, request.args);
  }
}

let last: Promise<unknown> = Promise.resolve();
scope.onmessage = ({ data }) => {
  // This one goes past the others, which wait for the import to end.
  if (data.kind === "cancel") {
    if (importing) importing.left = true;
    return;
  }
  const { id } = data;
  // One request after another. What a request wrote is waited for apart, and holds up no other.
  const turn = last.then(async () => {
    const value = await answer(data);
    return { value, written: keeper.settled() };
  });
  last = turn.catch(() => undefined);
  void turn.then(async ({ value, written }) => {
    await written;
    scope.postMessage({ id, answer: value });
  }).catch((error: unknown) => scope.postMessage({ id, error: failure(error) }));
};
