/**
 * The worker of the calculations: the counts of Prepare, the repeated passages and the analysis.
 *
 * It has its own copy of the project, which follows the worker of the project. Counts are taken a
 * few texts at a time, so that any other request is answered between two of them, and a count for
 * settings that are no longer those of the screen is dropped.
 */
import init, { BrowserAppWorkspace } from "virtual:corpuswright-wasm";
import { failure } from "./failure";
import type { CalculationRequest, ProjectChange, WorkerAnswer } from "./messages";
import { nextTurn, SLICE } from "./work";

type Command = Extract<CalculationRequest, { kind: "command" }>;

/** Work that is done in slices. A lower rank goes first. */
interface Job {
  id: number;
  rank: number;
  /** The cleaning settings of a count, or null for work that has none. */
  settings: string | null;
  /** The answer, or undefined while there is more to do. */
  step(): unknown;
  drop(): void;
}

const KEYNESS = 0;
const COUNTS = ["preparation_text_summaries_command", "preparation_literal_counts_command", "cleaning_rule_effect_command"];
/** These leave a comparison of subcorpora that is running without a reader. */
const END_KEYNESS = new Set([
  "build_analysis_corpus_command", "query_keyness_command", "query_keyness_chance_command",
  "cancel_keyness_command", "load_project_source_records_command", "clear_corpus_command",
]);

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<CalculationRequest>) => void) | null;
  postMessage(value: WorkerAnswer): void;
};

const ready = init().then(() => new BrowserAppWorkspace());
const waiting: CalculationRequest[] = [];
let jobs: Job[] = [];
let running = false;

function command(engine: BrowserAppWorkspace, name: string, args: Record<string, unknown>): unknown {
  return JSON.parse(engine.command(name, JSON.stringify(args), new Date().toISOString()));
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
  if (name === "query_keyness_command" || name === "query_keyness_chance_command") {
    const chance = name === "query_keyness_chance_command";
    command(engine, chance ? "begin_keyness_chance" : "begin_keyness", args);
    const step = chance ? "step_keyness_chance" : "step_keyness";
    return {
      id, rank: KEYNESS, settings: null,
      step: () => command(engine, step, {}) ?? undefined,
      drop: () => undefined,
    };
  }
  const rank = COUNTS.indexOf(name) + 1;
  if (rank === 0 || !engine.begin_work(id, name, JSON.stringify(args), new Date().toISOString())) return null;
  return {
    id, rank, settings: JSON.stringify(args.cleaningConfig),
    step: () => {
      const answer = engine.step_work(id);
      return answer === undefined ? undefined : JSON.parse(answer) as unknown;
    },
    drop: () => engine.drop_work(id),
  };
}

function start(engine: BrowserAppWorkspace, request: Command): void {
  const { id, command: name, args } = request;
  if (END_KEYNESS.has(name)) drop(({ rank }) => rank === KEYNESS, "Key words request was cancelled.");
  if (name === "load_project_source_records_command" || name === "clear_corpus_command") dropCounts(() => true);
  try {
    const job = jobOf(engine, request);
    if (job) {
      jobs.push(job);
      jobs.sort((a, b) => a.rank - b.rank || a.id - b.id);
      return;
    }
    const answer = command(engine, name, args);
    for (const event of JSON.parse(engine.take_events()) as Array<{ event: string; payload: unknown }>) {
      scope.postMessage(event);
    }
    scope.postMessage({ id, answer });
  } catch (error) {
    scope.postMessage({ id, error: failure(error) });
  }
}

/** Go on with the first job for a moment. */
function advance(job: Job): void {
  const until = performance.now() + SLICE;
  try {
    do {
      const answer = job.step();
      if (answer !== undefined) {
        jobs = jobs.filter((other) => other !== job);
        scope.postMessage({ id: job.id, answer });
        return;
      }
    } while (performance.now() < until);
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
    else if (request?.kind === "change") {
      // What follows from a change that could not be read is said by the command that needs it.
      try { follow(engine, request.change); } catch (error) { console.warn(failure(error)); }
    } else if (jobs.length > 0) {
      advance(jobs[0]);
      await nextTurn();
    } else break;
  }
  running = false;
}

scope.onmessage = ({ data }) => {
  waiting.push(data);
  void work();
};
