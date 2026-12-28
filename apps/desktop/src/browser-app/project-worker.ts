/** The worker of the page: the engine, the files of the open project and their storage. */
import init, { BrowserAppWorkspace } from "virtual:corpuswright-wasm";
import type { BrowserProjectRecord } from "../app/project-host";
import { PROJECT_LANGUAGE_UPGRADE_REQUIRED } from "../features/project/errors";
import {
  projectFolder,
  projectIdFromRoot,
  STORAGE_EVENT,
  type FileChange,
  type ProjectRequest,
  type StorageStatus,
  type WorkerAnswer,
} from "./messages";
import { listStored, loadStored, removeStored, StorageUnavailable, storeChanges } from "./storage";
import { failure } from "./failure";

const MANIFEST = ".corpuswright/project.json";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ProjectRequest>) => void) | null;
  postMessage(value: WorkerAnswer): void;
};

const ready = init().then(() => new BrowserAppWorkspace());
/** The projects that this tab has open. There are two only while one takes the place of another. */
const open = new Set<string>();
/** Those with changes that the storage refused. They stay in memory. */
const refused = new Set<string>();
let status: StorageStatus = "kept";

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

/** Take a project out of memory, once the storage has all of it. */
function drop(engine: BrowserAppWorkspace, projectId: string): void {
  if (open.has(projectId) || refused.has(projectId)) return;
  engine.remove_tree_clean(projectFolder(projectId));
}

function leave(engine: BrowserAppWorkspace, projectIds: Iterable<string>): void {
  for (const projectId of [...projectIds]) {
    open.delete(projectId);
    drop(engine, projectId);
  }
}

async function enter(engine: BrowserAppWorkspace, projectId: string): Promise<void> {
  if (open.has(projectId)) return;
  if (!inMemory(engine, projectId)) {
    const files = await loadStored(projectId).catch(() => {
      throw Error("The project could not be read from the browser's storage.");
    });
    if (files.length === 0) throw Error("The project is no longer in this browser.");
    for (const { path, bytes } of files) engine.seed_file(path, bytes);
  }
  open.add(projectId);
}

const IMPORTS = new Set(["fast_import_project_source_files_command", "fast_import_project_source_folder_command"]);
let imports = 0;

/** Bring files that were chosen into the folder of a project. The engine puts them back when this fails. */
function bringFiles(engine: BrowserAppWorkspace, command: string, args: Record<string, unknown>): unknown {
  const id = ++imports;
  engine.begin_work(id, command, JSON.stringify(args), new Date().toISOString());
  for (;;) {
    const answer = engine.step_work(id);
    if (answer !== undefined) return JSON.parse(answer);
  }
}

const KEYNESS = new Map([
  ["query_keyness_command", "keyness"],
  ["query_keyness_chance_command", "keyness_chance"],
]);

/** The engine compares subcorpora in steps. */
function compare(engine: BrowserAppWorkspace, name: string, args: Record<string, unknown>): unknown {
  const now = new Date().toISOString();
  engine.command(`begin_${name}`, JSON.stringify(args), now);
  for (;;) {
    const answer = JSON.parse(engine.command(`step_${name}`, "{}", now)) as unknown;
    if (answer !== null) return answer;
  }
}

const OPENING = new Set(["open_corpus_project_command", "upgrade_project_language_command"]);

async function run(engine: BrowserAppWorkspace, command: string, args: Record<string, unknown>): Promise<unknown> {
  const request = args.request as { rootPath?: string } | undefined;
  const root = args.rootPath ?? args.path ?? request?.rootPath;
  const projectId = typeof root === "string" ? projectIdFromRoot(root) : null;
  const creating = command === "create_corpus_project_command";
  const opened = projectId !== null && !open.has(projectId) && OPENING.has(command);
  if (projectId && creating) open.add(projectId);
  else if (projectId && OPENING.has(command)) await enter(engine, projectId);
  else if (projectId && !open.has(projectId)) throw Error("The project is not open.");

  let answer: unknown;
  try {
    const keyness = KEYNESS.get(command);
    answer = IMPORTS.has(command) ? bringFiles(engine, command, args)
      : keyness ? compare(engine, keyness, args)
      : JSON.parse(engine.command(command, JSON.stringify(args), new Date().toISOString()));
  } catch (error) {
    // A project that asks for its language stays open for the answer.
    if (projectId && (creating || OPENING.has(command)) && !String(error).includes(PROJECT_LANGUAGE_UPGRADE_REQUIRED)) {
      if (creating) engine.remove_tree_clean(projectFolder(projectId));
      leave(engine, [projectId]);
    }
    throw error;
  }
  // The files of texts that were removed stay until the project is closed, to be restored.
  if (opened) engine.remove_files_left(projectFolder(projectId));
  await changed(engine);
  if (command === "clear_corpus_command") leave(engine, open);
  else if (projectId && (creating || OPENING.has(command))) {
    leave(engine, [...open].filter((other) => other !== projectId));
  }
  return answer;
}

function say(next: StorageStatus): void {
  if (status === next) return;
  status = next;
  scope.postMessage({ event: STORAGE_EVENT, payload: status });
}

/** Write what the last command changed in a project, with what was refused before. */
async function store(engine: BrowserAppWorkspace, projectId: string, paths: string[]): Promise<void> {
  const changed = refused.has(projectId) ? filesBelow(engine, projectFolder(projectId)) : [];
  try {
    await storeChanges(describe(engine, projectId), contents(engine, [...new Set([...changed, ...paths])]));
    refused.delete(projectId);
    if (refused.size === 0) say("kept");
  } catch (error) {
    refused.add(projectId);
    say(error instanceof StorageUnavailable ? "unavailable" : "failed");
  }
}

/** Pass on the events of the last command, and write its changes. */
async function changed(engine: BrowserAppWorkspace): Promise<void> {
  for (const event of JSON.parse(engine.take_events()) as Array<{ event: string; payload: unknown }>) scope.postMessage(event);
  const dirty = new Map<string, string[]>();
  for (const { path } of JSON.parse(engine.take_dirty_paths()) as Array<{ path: string }>) {
    const projectId = projectIdFromRoot(path);
    if (projectId) dirty.set(projectId, [...dirty.get(projectId) ?? [], path]);
  }
  for (const [projectId, paths] of dirty) await store(engine, projectId, paths);
}

/** False while the storage does not even list its projects. */
let listed = true;

async function listProjects(engine: BrowserAppWorkspace): Promise<BrowserProjectRecord[]> {
  let stored: BrowserProjectRecord[] = [];
  try {
    stored = await listStored();
    if (!listed) scope.postMessage({ event: STORAGE_EVENT, payload: status });
    listed = true;
  } catch {
    if (status === "kept") scope.postMessage({ event: STORAGE_EVENT, payload: "unavailable" });
    listed = false;
  }
  // A project that the storage refused is still in memory.
  const waiting = [...refused].map((projectId) => describe(engine, projectId));
  const ids = new Set(waiting.map(({ id }) => id));
  return [...waiting, ...stored.filter(({ id }) => !ids.has(id))]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function removeProject(engine: BrowserAppWorkspace, projectId: string): Promise<void> {
  try {
    await removeStored(projectId);
  } catch {
    throw Error("The storage of the browser refused the removal. The project was not removed.");
  }
  refused.delete(projectId);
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
    case "command": return run(engine, request.command, request.args);
  }
}

let last: Promise<unknown> = Promise.resolve();
scope.onmessage = ({ data }) => {
  const { id } = data;
  // One request after another.
  last = last.then(() => answer(data)).then(
    (value) => scope.postMessage({ id, answer: value }),
    (error: unknown) => scope.postMessage({ id, error: failure(error) }),
  );
};
