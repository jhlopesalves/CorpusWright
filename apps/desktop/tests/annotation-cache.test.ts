import {
  annotationHeartbeatLine,
  annotationScreenState,
  annotationTimeRemaining,
  appendAnnotationTokenProgressSample,
  estimateAnnotationTokenThroughput,
  formatAnnotationElapsed,
  formatAnnotationTokenRate,
  type AnnotationLayerTransientState,
} from "../src/features/analyse/annotation/control.ts";
import type { AnnotationCacheBuildProgress } from "../src/generated/AnnotationCacheBuildProgress.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function progress(
  filesDone: number,
  filesTotal: number,
  tokensDone: bigint,
  tokensTotal: bigint,
  currentPhase: AnnotationCacheBuildProgress["current_phase"],
): AnnotationCacheBuildProgress {
  return {
    files_done: filesDone,
    files_total: filesTotal,
    tokens_done: tokensDone,
    tokens_total: tokensTotal,
    current_phase: currentPhase,
  };
}

const building = (
  current: AnnotationCacheBuildProgress | null,
  progressSamples: Array<{ atMs: number; tokensDone: bigint }> = [],
  cancellationRequested = false,
): AnnotationLayerTransientState => ({
  status: "building", elapsedMs: 90_000, annotatingElapsedMs: 50_000, cancellationRequested, progress: current, progressSamples,
});
const running = (...given: Parameters<typeof building>) => {
  const state = annotationScreenState("missing", building(...given));
  if (state.kind !== "running") throw new Error("The annotation should run");
  return state;
};

for (const state of ["missing", "stale", "ready"] as const) {
  assert(annotationScreenState(state, null).kind === state, `${state} should be shown as it is`);
}
assert(annotationScreenState("invalid", null).kind === "stale", "An annotation that cannot be read is replaced like an old one");
assert(annotationScreenState(null, null).kind === "unknown", "Nothing is said before the state is known");
assert(annotationScreenState("missing", { status: "failed", message: "UDPipe failed." }).kind === "failed", "A failure should be shown");
assert(annotationScreenState("missing", { status: "cancelled" }).kind === "cancelled", "A cancelled annotation should be shown");
assert(running(null).phase === null && running(null).tokensTotal === 0, "No amount is shown before the first one arrives");
assert(running(null, [], true).cancelling, "A requested cancellation should be acknowledged");
assert(
  running(progress(0, 10, 0n, 0n, { type: "LoadingModel" })).remaining === null,
  "The time left is not told while the model is loaded",
);

const annotating = running(progress(25, 100, 40000n, 200000n, { type: "Annotating" }), [
  { atMs: 0, tokensDone: 0n },
  { atMs: 50000, tokensDone: 40000n },
]);
assert(annotating.tokensDone === 40_000 && annotating.tokensTotal === 200_000, "The share is that of the tokens");
assert(annotating.filesDone === 25 && annotating.filesTotal === 100, "The texts done should be shown");
assert(annotating.remaining === 200_000, "The time left should follow the rolling pace of the tokens");
assert(
  running(progress(1, 100, 10000n, 200000n, { type: "Annotating" }), [
    { atMs: 0, tokensDone: 0n },
    { atMs: 20000, tokensDone: 10000n },
  ]).remaining === null,
  "The time left should wait for enough of the work",
);
const overdone = running(progress(105, 100, 250n, 100n, { type: "Annotating" }));
assert(overdone.tokensDone === 100 && overdone.filesDone === 100, "The amounts should not pass their totals");
assert(
  annotationTimeRemaining(progress(5, 10, 10000n, 70000n, { type: "Annotating" }), [
    { atMs: 0, tokensDone: 0n },
    { atMs: 30000, tokensDone: 10000n },
  ]) === 180_000,
  "The tokens left should be divided by the pace",
);
assert(formatAnnotationElapsed(38_000) === "38s elapsed" && formatAnnotationElapsed(200_000) === "3m 20s elapsed", "The time spent should be short");

const rollingSamples = [
  { atMs: 0, tokensDone: 0n },
  { atMs: 40000, tokensDone: 40000n },
  { atMs: 100000, tokensDone: 220000n },
];
assert(
  estimateAnnotationTokenThroughput(rollingSamples) === 3000,
  "Throughput should use the trailing 60s token window",
);
assert(
  estimateAnnotationTokenThroughput([
    { atMs: 0, tokensDone: 0n },
    { atMs: 20000, tokensDone: 20000n },
  ]) === null,
  "Throughput should wait for at least a 30s window",
);
assert(
  annotationHeartbeatLine(
    progress(5, 10, 10000n, 70000n, { type: "Annotating" }),
    [
      { atMs: 0, tokensDone: 0n },
      { atMs: 30000, tokensDone: 37500n },
    ],
  ) === "annotating – 1,300 tokens/s",
  "Heartbeat throughput should round coarsely to hundreds",
);
assert(
  formatAnnotationTokenRate(1249) === "1,200 tokens/s",
  "Token rate formatting should round to hundreds",
);
assert(
  formatAnnotationTokenRate(99) === "under 100 tokens/s",
  "Token rate formatting should not floor slow throughput to 100",
);
assert(
  appendAnnotationTokenProgressSample([{ atMs: 0, tokensDone: 0n }], { atMs: 61000, tokensDone: 61000n }).length === 1,
  "Token sample history should keep only the trailing throughput window",
);
