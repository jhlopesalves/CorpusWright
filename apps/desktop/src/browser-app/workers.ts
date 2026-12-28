/** The two workers of the page, and which of them answers a command. */
import { ipcRejection } from "../app/ipc-error";
import { effectiveCleaningConfig } from "../features/prepare/cleaning/effective-config";
import { type CalculationRequest, type CancelImport, type ProjectRequest, type WorkerAnswer } from "./messages";

/** Commands about the project itself, and about one text of it. */
const PROJECT_COMMANDS = new Set([
  "inspect_project_intake_command",
  "open_corpus_project_command",
  "upgrade_project_language_command",
  "query_project_sources_command",
  "query_project_source_selection_action_summary_command",
  "fast_import_project_source_files_command",
  "fast_import_project_source_folder_command",
  "review_project_source_files_import_command",
  "review_project_source_folder_import_command",
  "confirm_project_source_files_import_command",
  "confirm_project_source_folder_import_command",
  "remove_project_source_selection_command",
  "restore_project_sources_command",
  "read_config_file_command",
  "read_prepare_settings_command",
  "save_prepare_settings_command",
  "load_repeated_artifact_decisions_command",
  "save_repeated_artifact_decisions_command",
  "read_prepare_exclusions_command",
  "replace_prepare_exclusions_command",
  "clear_prepare_exclusions_command",
  "replace_speaker_labels_command",
  "preparation_blocks_command",
  "speaker_label_places_command",
  "read_project_source_preview_command",
]);

/** Commands that leave the work of another one. */
const CANCELS: Record<string, string> = {
  cancel_analysis_build_command: "build_analysis_corpus_command",
  cancel_repeated_artifacts_command: "scan_repeated_passages_command",
  cancel_export_command: "export_corpus_command",
};

/** Commands that both follow: which texts are loaded. */
const SHARED_COMMANDS = new Set(["load_project_source_records_command", "clear_corpus_command"]);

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

  constructor(worker: Worker, forward?: (change: WorkerAnswer & { change: unknown }) => void) {
    this.#worker = worker;
    worker.onmessage = ({ data }: MessageEvent<WorkerAnswer>) => {
      if ("event" in data) emit(data.event, data.payload);
      else if ("change" in data) forward?.(data);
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

const calculations = new Worker(new URL("./calculation-worker.ts", import.meta.url), { type: "module" });
const calculation = new Line<Extract<CalculationRequest, { id: number }>>(calculations);

function tell(message: Exclude<CalculationRequest, { id: number }>, transfer: Transferable[] = []): void {
  calculations.postMessage(message, transfer);
}

/** A change reaches the calculations before the page has the answer of the command that made it. */
const projects = new Worker(new URL("./project-worker.ts", import.meta.url), { type: "module" });
const project = new Line<ProjectRequest>(
  projects,
  (message) => {
    if (!("change" in message)) return;
    const { change } = message as Extract<WorkerAnswer, { change: unknown }>;
    tell({ kind: "change", change }, change.files.flatMap(({ bytes }) => (bytes ? [bytes.buffer as ArrayBuffer] : [])));
  },
);

export const askProject = project.ask.bind(project) as typeof project.ask;

/** Leave the files that are being brought into a project. */
export function cancelImport(): void {
  projects.postMessage({ kind: "cancel" } satisfies CancelImport);
}

export async function invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const request = { kind: "command", command, args } as const;
  if (command in CANCELS) {
    tell({ kind: "cancel", command: CANCELS[command] });
    return null as T;
  }
  if (SHARED_COMMANDS.has(command)) {
    const [answer, copy] = await Promise.all([project.ask<T>(request), calculation.ask<T>(request)]);
    const version = (value: unknown) => (value as { corpusVersion?: number } | null)?.corpusVersion;
    if (version(answer) !== version(copy)) throw ipcRejection("The texts could not be loaded. They load again when the page is reloaded.");
    return answer;
  }
  if (!PROJECT_COMMANDS.has(command)) return calculation.ask<T>(request);
  if (command === "save_prepare_settings_command") {
    tell({ kind: "settings", cleaningConfig: JSON.stringify(effectiveCleaningConfig()) });
  }
  return project.ask<T>(request);
}
