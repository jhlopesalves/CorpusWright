/**
 * The worker of the calculations: the counts of Prepare, the repeated passages and the analysis.
 *
 * It has its own copy of the project, which follows the worker of the project. What takes long is
 * done a few texts at a time, so that any other request is answered between two of them, and work
 * that is cancelled leaves nothing. A count for settings that are no longer those of the screen is
 * dropped.
 */
import init, { BrowserAppWorkspace } from "virtual:corpuswright-wasm";
import { failure } from "./failure";
import {
  DOWNLOAD_CANCELLED, EXPORT_CANCELLED, PROJECT_FILE_COMMAND, type Archive, type CalculationRequest, type ProjectChange,
  type WorkerAnswer,
} from "./messages";
import { nextTurn, SLICE } from "./work";

type Command = Extract<CalculationRequest, { kind: "command" }>;

/** Work that is done in slices. A lower rank goes first. */
interface Job {
  id: number;
  command: string;
  rank: number;
  /** The cleaning settings of a count, or null for work that has none. */
  settings: string | null;
  /** The answer, or undefined while there is more to do. */
  step(): unknown;
  drop(): void;
}

const KEYNESS = "query_keyness_command";
const CHANCE = "query_keyness_chance_command";
const BUILD = "build_analysis_corpus_command";
const EXPORT = "export_corpus_command";
const SCAN = "scan_repeated_passages_command";
const LABELS = "speaker_labels_command";
/** What the person waits for goes first, and what fills the screen follows. */
const ORDER = [BUILD, EXPORT, PROJECT_FILE_COMMAND, KEYNESS, CHANCE, "preparation_text_summaries_command", SCAN, LABELS,
  "preparation_literal_counts_command", "cleaning_rule_effect_command"];
/** Counts of the processed texts, which another decision or another setting makes useless. */
const COUNTS = new Set(["preparation_text_summaries_command", "preparation_literal_counts_command", "cleaning_rule_effect_command"]);
/** The screen shows only the last of these. */
const ALONE = new Set([BUILD, SCAN, LABELS]);
/** These answer with a file. */
const ARCHIVES = new Set([EXPORT, PROJECT_FILE_COMMAND]);
/** What is said of work that is cancelled. The first is what the desktop says. */
const CANCELLED: Record<string, string> = {
  [BUILD]: "Analysis build cancelled.",
  [SCAN]: "The scan was cancelled.",
  [EXPORT]: EXPORT_CANCELLED,
  [PROJECT_FILE_COMMAND]: DOWNLOAD_CANCELLED,
};
/** These leave a comparison of subcorpora that is running without a reader. */
const END_KEYNESS = new Set([
  "build_analysis_corpus_command", "query_keyness_command", "query_keyness_chance_command",
  "cancel_keyness_command", "load_project_source_records_command", "clear_corpus_command",
]);

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<CalculationRequest>) => void) | null;
  postMessage(value: WorkerAnswer, transfer?: Transferable[]): void;
};

const ready = init().then(() => new BrowserAppWorkspace());
const waiting: CalculationRequest[] = [];
let jobs: Job[] = [];
let running = false;

function command(engine: BrowserAppWorkspace, name: string, args: Record<string, unknown>): unknown {
  return JSON.parse(engine.command(name, JSON.stringify(args), new Date().toISOString()));
}

function tell(engine: BrowserAppWorkspace): void {
  for (const event of JSON.parse(engine.take_events()) as Array<{ event: string; payload: unknown }>) {
    scope.postMessage(event);
  }
}

function drop(useless: (job: Job) => boolean, reason: string): void {
  const dropped = jobs.filter(useless);
  jobs = jobs.filter((job) => !dropped.includes(job));
  for (const job of dropped) {
    job.drop();
    scope.postMessage({ id: job.id, error: reason });
  }
}

const dropCounts = (useless: (settings: string) => boolean) =>
  drop(({ settings }) => settings !== null && useless(settings), "The count was replaced by another.");

function follow(engine: BrowserAppWorkspace, change: ProjectChange): void {
  for (const folder of change.dropped) engine.remove_tree_clean(folder);
  for (const { path, bytes } of change.files) {
    if (bytes) engine.seed_file(path, bytes);
    else engine.remove_tree_clean(path);
  }
  if (change.decisions) {
    dropCounts(() => true);
    engine.adopt_decisions();
  }
}

/** The work of a command that is done in slices, or null when it is answered at once. */
function jobOf(engine: BrowserAppWorkspace, { id, command: name, args }: Command): Job | null {
  const rank = ORDER.indexOf(name);
  if (rank < 0) return null;
  if (name === KEYNESS || name === CHANCE) {
    const chance = name === CHANCE;
    command(engine, chance ? "begin_keyness_chance" : "begin_keyness", args);
    const step = chance ? "step_keyness_chance" : "step_keyness";
    return {
      id, command: name, rank, settings: null,
      step: () => command(engine, step, {}) ?? undefined,
      drop: () => undefined,
    };
  }
  if (ALONE.has(name)) drop((job) => job.command === name, "The request was replaced by another.");
  if (!engine.begin_work(id, name, JSON.stringify(args), new Date().toISOString())) return null;
  return {
    id, command: name, rank, settings: COUNTS.has(name) ? JSON.stringify(args.cleaningConfig) : null,
    step: () => {
      const answer = engine.step_work(id);
      if (answer === undefined) return undefined;
      const value = JSON.parse(answer) as unknown;
      return ARCHIVES.has(name) ? { ...value as object, archive: engine.take_archive(id) } : value;
    },
    drop: () => engine.drop_work(id),
  };
}

function start(engine: BrowserAppWorkspace, request: Command): void {
  const { id, command: name, args } = request;
  if (END_KEYNESS.has(name)) drop(({ command }) => command === KEYNESS || command === CHANCE, "Key words request was cancelled.");
  // Whatever is running is about the texts that were loaded before, except the file of a project.
  if (name === "clear_corpus_command") drop(({ command }) => command === PROJECT_FILE_COMMAND, DOWNLOAD_CANCELLED);
  if (name === "load_project_source_records_command" || name === "clear_corpus_command") {
    drop(({ command }) => command !== PROJECT_FILE_COMMAND, "The texts were loaded again.");
  }
  try {
    const job = jobOf(engine, request);
    if (job) {
      jobs.push(job);
      jobs.sort((a, b) => a.rank - b.rank || a.id - b.id);
      return;
    }
    const answer = command(engine, name, args);
    tell(engine);
    scope.postMessage({ id, answer });
  } catch (error) {
    scope.postMessage({ id, error: failure(error) });
  }
}

/** Go on with the first job for a moment. */
function advance(engine: BrowserAppWorkspace, job: Job): void {
  const until = performance.now() + SLICE;
  try {
    do {
      const answer = job.step();
      if (answer !== undefined) {
        jobs = jobs.filter((other) => other !== job);
        const archive = ARCHIVES.has(job.command) ? (answer as Archive).archive.buffer as ArrayBuffer : null;
        scope.postMessage({ id: job.id, answer }, archive ? [archive] : []);
        return;
      }
    } while (performance.now() < until);
    tell(engine);
  } catch (error) {
    jobs = jobs.filter((other) => other !== job);
    scope.postMessage({ id: job.id, error: failure(error) });
  }
}

async function work(): Promise<void> {
  if (running) return;
  running = true;
  const engine = await ready;
  for (;;) {
    const request = waiting.shift();
    if (request?.kind === "command") start(engine, request);
    else if (request?.kind === "settings") dropCounts((settings) => settings !== request.cleaningConfig);
    else if (request?.kind === "cancel") drop(({ command }) => command === request.command, CANCELLED[request.command]);
    else if (request?.kind === "change") {
      // What follows from a change that could not be read is said by the command that needs it.
      try { follow(engine, request.change); } catch (error) { console.warn(failure(error)); }
    } else if (jobs.length > 0) {
      advance(engine, jobs[0]);
      await nextTurn();
    } else break;
  }
  running = false;
}

scope.onmessage = ({ data }) => {
  waiting.push(data);
  void work();
};
