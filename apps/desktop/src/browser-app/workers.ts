/** The worker of the page, and what it is asked. */
import { ipcRejection } from "../app/ipc-error";
import type { ProjectRequest, WorkerAnswer } from "./messages";

type EventHandler = (event: { payload: unknown }) => void;
const listeners = new Map<string, Set<EventHandler>>();

export function emit(event: string, payload: unknown): void {
  for (const handler of [...listeners.get(event) ?? []]) handler({ payload });
}

export function subscribe(event: string, handler: EventHandler): () => void {
  const handlers = listeners.get(event) ?? new Set();
  listeners.set(event, handlers.add(handler));
  return () => { handlers.delete(handler); };
}

/** A worker whose requests are answered by number. */
class Line<Request extends { id: number }> {
  readonly #worker: Worker;
  readonly #open = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>();
  #last = 0;

  constructor(worker: Worker) {
    this.#worker = worker;
    worker.onmessage = ({ data }: MessageEvent<WorkerAnswer>) => {
      if ("event" in data) emit(data.event, data.payload);
      else {
        const request = this.#open.get(data.id);
        this.#open.delete(data.id);
        if ("error" in data) request?.reject(ipcRejection(data.error));
        else request?.resolve(data.answer);
      }
    };
    worker.onerror = () => {
      for (const { reject } of this.#open.values()) reject(ipcRejection("The application stopped. It starts again when the page is reloaded."));
      this.#open.clear();
    };
  }

  ask<Answer>(request: Request extends unknown ? Omit<Request, "id"> : never, transfer: Transferable[] = []): Promise<Answer> {
    const id = ++this.#last;
    return new Promise<Answer>((resolve, reject) => {
      this.#open.set(id, { resolve: (value) => resolve(value as Answer), reject });
      this.#worker.postMessage({ ...request, id }, transfer);
    });
  }
}

const project = new Line<ProjectRequest>(
  new Worker(new URL("./project-worker.ts", import.meta.url), { type: "module" }),
);

export const askProject = project.ask.bind(project) as typeof project.ask;

export function invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  return project.ask<T>({ kind: "command", command, args });
}
