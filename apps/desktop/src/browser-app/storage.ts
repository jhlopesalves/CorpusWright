/**
 * The projects in the storage of the browser: one record for each project, and one for each of its
 * files. Every function throws when the storage refuses, and the caller decides what is said.
 */
import type { BrowserProjectRecord } from "../app/project-host";
import type { FileChange } from "./messages";
import { projectFolder } from "./messages";

const DATABASE_NAME = "corpuswright-app-projects-v1";
const DATABASE_VERSION = 1;
const PROJECTS_STORE = "projects";
const FILES_STORE = "files";
const FILES_BY_PROJECT = "byProject";

interface StoredFile {
  projectId: string;
  path: string;
  bytes: Uint8Array;
}

/** The storage could not be opened at all, unlike a write that was refused. */
export class StorageUnavailable extends Error {}

/** The storage no longer has a project that it had: the data of the browser was cleared. */
export class ProjectErased extends Error {}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const unavailable = (reason: unknown) => reject(new StorageUnavailable(String(reason)));
    let request: IDBOpenDBRequest;
    try {
      // A browser that keeps nothing has no such name, or refuses it.
      request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    } catch (error) {
      unavailable(error);
      return;
    }
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(PROJECTS_STORE)) {
        database.createObjectStore(PROJECTS_STORE, { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains(FILES_STORE)) {
        const files = database.createObjectStore(FILES_STORE, { keyPath: ["projectId", "path"] });
        files.createIndex(FILES_BY_PROJECT, "projectId", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => unavailable(request.error);
    request.onblocked = () => unavailable("The storage is in use by another version.");
  });
}

function answered<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Run one transaction. It is over when the storage has it, and not when the last request ends. */
async function transaction<T>(
  mode: IDBTransactionMode,
  work: (projects: IDBObjectStore, files: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const database = await openDatabase();
  try {
    const running = database.transaction([PROJECTS_STORE, FILES_STORE], mode);
    const over = new Promise<void>((resolve, reject) => {
      running.oncomplete = () => resolve();
      running.onerror = () => reject(running.error);
      running.onabort = () => reject(running.error ?? Error("The storage ended the transaction."));
    });
    // The transaction can end before the work has, and is read below in either case.
    over.catch(() => undefined);
    let answer: T;
    try {
      answer = await work(running.objectStore(PROJECTS_STORE), running.objectStore(FILES_STORE));
    } catch (error) {
      // Nothing of a write that failed in the middle stays.
      try { running.abort(); } catch { /* It has ended already. */ }
      throw error;
    }
    await over;
    return answer;
  } finally {
    database.close();
  }
}

export function listStored(): Promise<BrowserProjectRecord[]> {
  return transaction("readonly", (projects) =>
    answered(projects.getAll() as IDBRequest<BrowserProjectRecord[]>));
}

export function loadStored(projectId: string): Promise<Array<{ path: string; bytes: Uint8Array }>> {
  return transaction("readonly", async (_, files) => {
    const rows = await answered(
      files.index(FILES_BY_PROJECT).getAll(projectId) as IDBRequest<StoredFile[]>,
    );
    return rows.map(({ path, bytes }) => ({ path: `${projectFolder(projectId)}/${path}`, bytes }));
  });
}

/** Which of these projects the storage does not have. */
export function missingOf(projectIds: readonly string[]): Promise<string[]> {
  return transaction("readonly", async (projects) => {
    const stored = new Set(await answered(projects.getAllKeys()));
    return projectIds.filter((projectId) => !stored.has(projectId));
  });
}

/**
 * Write what changed in a project, all of it or nothing. The changes of a project that is `stored`
 * are no whole project, and are not written where the rest was erased.
 */
export function storeChanges(project: BrowserProjectRecord, changes: FileChange[], stored: boolean): Promise<void> {
  const prefix = `${projectFolder(project.id)}/`;
  return transaction("readwrite", async (projects, files) => {
    if (stored && await answered(projects.getKey(project.id)) === undefined) throw new ProjectErased();
    await answered(projects.put(project));
    await Promise.all(changes.map(async ({ path, bytes }) => {
      const relative = path.slice(prefix.length);
      if (bytes === null) await answered(files.delete([project.id, relative]));
      else await answered(files.put({ projectId: project.id, path: relative, bytes } satisfies StoredFile));
    }));
  });
}

export function removeStored(projectId: string): Promise<void> {
  return transaction("readwrite", async (projects, files) => {
    const keys = await answered(files.index(FILES_BY_PROJECT).getAllKeys(projectId));
    await answered(projects.delete(projectId));
    await Promise.all(keys.map(async (key) => { await answered(files.delete(key)); }));
  });
}
