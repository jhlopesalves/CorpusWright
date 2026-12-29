/**
 * Keeps the changed files of the projects until the storage of the browser has them.
 *
 * A file leaves the list only after the write that holds it has succeeded, so a refused write
 * loses nothing: it is tried again, with what the file holds by then, and the page says meanwhile
 * that the project is not being kept. A project that was erased from the storage is not written
 * again: whoever clears the data of a browser does not want it back.
 */
import type { StorageState, StorageStatus } from "./messages";
import { projectIdFromRoot } from "./messages";
import { ProjectErased, StorageUnavailable } from "./storage";

const FIRST_WAIT = 1_000;
const LONGEST_WAIT = 30_000;

export interface KeeperHost {
  /** Write the present contents of these files of one project. */
  store(projectId: string, paths: string[]): Promise<void>;
  report(state: StorageState): void;
  /** The storage has everything of this project. */
  kept(projectId: string): void;
}

function statusOf(error: unknown): StorageStatus {
  if (error instanceof StorageUnavailable) return "unavailable";
  return (error as { name?: unknown } | null)?.name === "QuotaExceededError" ? "full" : "failed";
}

export class Keeper {
  readonly #host: KeeperHost;
  /** The files to write, each with the change that it waits for. */
  readonly #waiting = new Map<string, number>();
  readonly #erased = new Set<string>();
  #changes = 0;
  #writing: Promise<void> = Promise.resolve();
  #status: StorageStatus = "kept";
  #said = "";
  #wait = FIRST_WAIT;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: KeeperHost) {
    this.#host = host;
    this.#said = JSON.stringify(this.state);
  }

  get state(): StorageState {
    return {
      status: this.#status,
      refused: this.#status === "kept" ? [] : [...this.#projects()],
      erased: [...this.#erased],
    };
  }

  note(paths: readonly string[]): void {
    for (const path of paths) {
      if (!this.#erased.has(projectIdFromRoot(path) ?? "")) this.#waiting.set(path, ++this.#changes);
    }
  }

  /** The memory has something of this project that the storage does not have. */
  holds(projectId: string): boolean {
    return this.#erased.has(projectId) || this.#projects().has(projectId);
  }

  /** The projects that must stay in memory. */
  held(): Set<string> {
    return new Set([...this.#projects(), ...this.#erased]);
  }

  #projects(): Set<string> {
    const projects = new Set<string>();
    for (const path of this.#waiting.keys()) {
      const project = projectIdFromRoot(path);
      if (project) projects.add(project);
    }
    return projects;
  }

  /** The storage had this project and has it no longer. */
  lose(projectId: string): void {
    this.#giveUp(projectId);
    this.#erased.add(projectId);
    this.#say();
  }

  forget(projectId: string): void {
    this.#giveUp(projectId);
    this.#erased.delete(projectId);
    this.#say();
  }

  #giveUp(projectId: string): void {
    for (const path of [...this.#waiting.keys()]) {
      if (projectIdFromRoot(path) === projectId) this.#waiting.delete(path);
    }
    if (this.#waiting.size === 0) this.#status = "kept";
  }

  /** Write what waits, after the write that is running. It ends with the attempt, good or bad. */
  flush(): Promise<void> {
    this.#writing = this.#writing.then(() => this.#attempt());
    return this.#writing;
  }

  /** Wait for the writes that were asked for. */
  settled(): Promise<void> {
    return this.#writing;
  }

  async #attempt(): Promise<void> {
    if (this.#waiting.size === 0) return;
    this.#cancelRetry();
    const kept: string[] = [];
    let status: StorageStatus = "kept";
    // One project can be too large for the storage while another has its place.
    for (const project of this.#projects()) {
      const batch = [...this.#waiting].filter(([path]) => projectIdFromRoot(path) === project);
      try {
        await this.#host.store(project, batch.map(([path]) => path));
        // A file that changed again during the write waits for the next one.
        for (const [path, change] of batch) {
          if (this.#waiting.get(path) === change) this.#waiting.delete(path);
        }
        if (!this.holds(project)) kept.push(project);
      } catch (error) {
        if (error instanceof ProjectErased) this.lose(project);
        else status = statusOf(error);
      }
    }
    this.#status = this.#waiting.size === 0 ? "kept" : status;
    this.#say();
    if (status === "kept") {
      this.#wait = FIRST_WAIT;
    } else {
      this.#timer = setTimeout(() => void this.flush(), this.#wait);
      this.#wait = Math.min(LONGEST_WAIT, this.#wait * 2);
    }
    for (const project of kept) this.#host.kept(project);
  }

  #cancelRetry(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #say(): void {
    const state = this.state;
    const said = JSON.stringify(state);
    if (this.#said === said) return;
    this.#said = said;
    this.#host.report(state);
  }
}
