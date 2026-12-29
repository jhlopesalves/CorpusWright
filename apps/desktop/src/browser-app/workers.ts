/** The two workers of the page, and which of them answers a command. */
import { DECISION_EVENT, type DecisionOnItsWay } from "../app/decisions";
import { ipcRejection } from "../app/ipc-error";
import { effectiveCleaningConfig } from "../features/prepare/cleaning/effective-config";
import * as journal from "./journal";
import { PROJECT_FILE_COMMAND, projectIdFromRoot, type CalculationRequest, type CancelImport, type ProjectRequest, type WorkerAnswer } from "./messages";

/** Commands about the project itself, and about one text of it. */
const PROJECT_COMMANDS = new Set([
  "inspect_project_intake_command",
  "open_corpus_project_command",
  "upgrade_project_language_command",
  "query_project_sources_command",
  "get_project_files_command",
  "set_project_files_aside_command",
  "project_file_extraction_count_command",
  "extract_project_file_batches_command",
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
  cancel_project_file_command: PROJECT_FILE_COMMAND,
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

/** The decisions that a worker does not have yet. One can wait for the one before it. */
const onTheirWay = new Set<Promise<unknown>>();

window.addEventListener(DECISION_EVENT, (event) => {
  const { command, rootPath, args, stored } = (event as CustomEvent<DecisionOnItsWay>).detail;
  const projectId = projectIdFromRoot(rootPath);
  if (!projectId) return;
  const over = stored.catch(() => undefined).finally(journal.note(projectId, command, args));
  onTheirWay.add(over);
  void over.finally(() => onTheirWay.delete(over));
});

/** Wait for the decisions that were made before this moment. */
export async function decided(): Promise<void> {
  await Promise.all(onTheirWay);
}

/** Leave the files, or the project file, that are being brought in. */
export function cancelImport(): void {
  projects.postMessage({ kind: "cancel" } satisfies CancelImport);
}

/** Do what a page before this one could not finish. A decision that no longer fits is left out. */
async function finish(projectId: string, rootPath: string): Promise<boolean> {
  const left = journal.unfinished(projectId);
  for (const { command, args } of left) {
    try {
      let { cleaningConfig } = args as { cleaningConfig: Record<string, unknown> };
      if (command !== "save_prepare_settings_command") {
        // The decisions before this one gave the exclusions another checksum.
        const { digest } = await project.ask<{ digest: string | null }>({
          kind: "command", command: "read_prepare_exclusions_command", args: { rootPath, cleaningConfig },
        });
        cleaningConfig = { ...cleaningConfig, prepare_exclusions_digest: digest };
      }
      await project.ask({ kind: "command", command, args: { ...args, rootPath, cleaningConfig } });
    } catch (error) { console.warn(error); }
  }
  journal.forget(projectId);
  return left.length > 0;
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
  const projectId = projectIdFromRoot(String(args.rootPath ?? args.path ?? ""));
  if (projectId && command === "save_prepare_settings_command") {
    tell({ kind: "settings", cleaningConfig: JSON.stringify(effectiveCleaningConfig()) });
  }
  const answer = await project.ask<T>(request);
  if (projectId && command === "open_corpus_project_command" && await finish(projectId, String(args.path))) {
    return project.ask<T>(request);
  }
  return answer;
}
