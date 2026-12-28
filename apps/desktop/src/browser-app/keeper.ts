/**
 * Keeps the changed files of the projects until the storage of the browser has them.
 *
 * A file leaves the list only after the write that holds it has succeeded, so a refused write
 * loses nothing: it is tried again, with what the file holds by then, and the page says meanwhile
 * that the project is not being kept.
 */
import type { StorageStatus } from "./messages";
import { projectIdFromRoot } from "./messages";
import { StorageUnavailable } from "./storage";

const FIRST_WAIT = 1_000;
const LONGEST_WAIT = 30_000;

export interface KeeperHost {
  /** Write the present contents of these files of one project. */
  store(projectId: string, paths: string[]): Promise<void>;
  report(status: StorageStatus): void;
  /** The storage has everything of this project. */
  kept(projectId: string): void;
}

export class Keeper {
  readonly #host: KeeperHost;
  /** The files to write, each with the change that it waits for. */
  readonly #waiting = new Map<string, number>();
  #changes = 0;
  #writing: Promise<void> = Promise.resolve();
  #status: StorageStatus = "kept";
  #wait = FIRST_WAIT;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: KeeperHost) {
    this.#host = host;
  }

  get status(): StorageStatus { return this.#status; }

  note(paths: readonly string[]): void {
    for (const path of paths) this.#waiting.set(path, ++this.#changes);
  }

  waitsFor(projectId: string): boolean {
    return this.projects().has(projectId);
  }

  /** The projects with something that the storage does not have. */
  projects(): Set<string> {
    const projects = new Set<string>();
    for (const path of this.#waiting.keys()) {
      const project = projectIdFromRoot(path);
      if (project) projects.add(project);
    }
    return projects;
  }

  forget(projectId: string): void {
    for (const path of [...this.#waiting.keys()]) {
      if (projectIdFromRoot(path) === projectId) this.#waiting.delete(path);
    }
    if (this.#waiting.size === 0) this.#say("kept");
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
    try {
      for (const project of this.projects()) {
        const batch = [...this.#waiting].filter(([path]) => projectIdFromRoot(path) === project);
        await this.#host.store(project, batch.map(([path]) => path));
        // A file that changed again during the write waits for the next one.
        for (const [path, change] of batch) {
          if (this.#waiting.get(path) === change) this.#waiting.delete(path);
        }
        if (!this.waitsFor(project)) kept.push(project);
      }
      this.#wait = FIRST_WAIT;
      this.#say("kept");
    } catch (error) {
      this.#say(error instanceof StorageUnavailable ? "unavailable" : "failed");
      this.#timer = setTimeout(() => void this.flush(), this.#wait);
      this.#wait = Math.min(LONGEST_WAIT, this.#wait * 2);
    }
    for (const project of kept) this.#host.kept(project);
  }

  #cancelRetry(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #say(status: StorageStatus): void {
    if (this.#status === status) return;
    this.#status = status;
    this.#host.report(status);
  }
}
