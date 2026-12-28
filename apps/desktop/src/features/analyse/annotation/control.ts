import type { AnnotationCacheState } from "../../../generated/AnnotationCacheState.js";

import type { AnnotationCacheBuildPhase } from "../../../generated/AnnotationCacheBuildPhase.js";
import type { AnnotationCacheBuildProgress } from "../../../generated/AnnotationCacheBuildProgress.js";

export type AnnotationLayerTransientState =
  | {
      status: "building";
      elapsedMs: number;
      annotatingElapsedMs: number | null;
      cancellationRequested: boolean;
      progress: AnnotationCacheBuildProgress | null;
      progressSamples: AnnotationTokenProgressSample[];
    }
  | { status: "failed"; message: string }
  | { status: "unsupported"; languages: string[] }
  | { status: "cancelled" };

/** What the lists that need the annotation show in its place, or "ready" when they can be shown. */
export type AnnotationScreenState =
  | { kind: "download"; read: number; total: number }
  | { kind: "downloadFailed" }
  | { kind: "packagedStale" }
  | { kind: "unavailable" }
  | { kind: "unknown" }
  | { kind: "ready" }
  | { kind: "missing" }
  | { kind: "stale" }
  | { kind: "cancelled" }
  | { kind: "failed"; message: string }
  | { kind: "unsupported"; languages: string[] }
  | {
      kind: "running";
      cancelling: boolean;
      phase: AnnotationCacheBuildPhase["type"] | null;
      filesDone: number;
      filesTotal: number;
      tokensDone: number;
      tokensTotal: number;
      /** Milliseconds left, or null while they cannot be told. */
      remaining: number | null;
    };

/** The state of the annotation. `cache` is null while it is not known. */
export function annotationScreenState(
  cache: AnnotationCacheState | null,
  transient: AnnotationLayerTransientState | null,
): AnnotationScreenState {
  switch (transient?.status) {
    case "failed": return { kind: "failed", message: transient.message };
    case "unsupported": return { kind: "unsupported", languages: transient.languages };
    case "cancelled": return { kind: "cancelled" };
    case "building": {
      const { progress } = transient;
      const { done, total } = progress ? clampTokenProgress(progress) : { done: 0n, total: 0n };
      return {
        kind: "running",
        cancelling: transient.cancellationRequested,
        phase: progress?.current_phase.type ?? null,
        filesDone: Math.min(progress?.files_done ?? 0, progress?.files_total ?? 0),
        filesTotal: progress?.files_total ?? 0,
        tokensDone: Number(done),
        tokensTotal: Number(total),
        remaining: progress?.current_phase.type === "Annotating"
          ? annotationTimeRemaining(progress, transient.progressSamples) : null,
      };
    }
  }
  if (cache === null) return { kind: "unknown" };
  // An annotation that cannot be read is replaced in the same way as one of other texts.
  return { kind: cache === "invalid" ? "stale" : cache };
}

/** Milliseconds that the tokens left take at the present pace, or null while it is not known. */
export function annotationTimeRemaining(
  progress: AnnotationCacheBuildProgress,
  samples: readonly AnnotationTokenProgressSample[],
): number | null {
  const { done, total } = clampTokenProgress(progress);
  const pace = estimateAnnotationTokenThroughput(samples);
  return pace === null ? null : Number(total - done) / pace * 1000;
}

export const ANNOTATION_THROUGHPUT_WINDOW_MS = 60000;
export const ANNOTATION_THROUGHPUT_MIN_SPAN_MS = 30000;

export interface AnnotationTokenProgressSample {
  atMs: number;
  tokensDone: bigint;
}

function formatNumber(value: number): string {
  return value.toLocaleString();
}

export function formatCoarseDuration(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = `${seconds % 60}`.padStart(2, "0");
  return `${minutes}m ${remainingSeconds}s`;
}

export function formatAnnotationElapsed(elapsedMs: number): string {
  return `${formatCoarseDuration(elapsedMs)} elapsed`;
}

function clampTokenProgress(progress: AnnotationCacheBuildProgress): {
  done: bigint;
  total: bigint;
} {
  const total = progress.tokens_total > 0n ? progress.tokens_total : 0n;
  const rawDone = progress.tokens_done > 0n ? progress.tokens_done : 0n;
  const done = rawDone > total ? total : rawDone;
  return { done, total };
}

export function appendAnnotationTokenProgressSample(
  samples: readonly AnnotationTokenProgressSample[],
  sample: AnnotationTokenProgressSample,
  windowMs = ANNOTATION_THROUGHPUT_WINDOW_MS,
): AnnotationTokenProgressSample[] {
  const cutoff = sample.atMs - windowMs;
  const retained = samples.filter((entry) =>
    Number.isFinite(entry.atMs) && entry.atMs >= cutoff && entry.atMs <= sample.atMs
  );
  const last = retained[retained.length - 1];
  if (last?.atMs === sample.atMs && last.tokensDone === sample.tokensDone) {
    return retained;
  }
  return [...retained, sample];
}

export function estimateAnnotationTokenThroughput(
  samples: readonly AnnotationTokenProgressSample[],
  windowMs = ANNOTATION_THROUGHPUT_WINDOW_MS,
  minSpanMs = ANNOTATION_THROUGHPUT_MIN_SPAN_MS,
): number | null {
  const latest = samples[samples.length - 1];
  if (!latest || !Number.isFinite(latest.atMs)) {
    return null;
  }

  const cutoff = latest.atMs - windowMs;
  let earliest: AnnotationTokenProgressSample | null = null;
  for (const sample of samples) {
    if (!Number.isFinite(sample.atMs) || sample.atMs < cutoff || sample.atMs > latest.atMs) {
      continue;
    }
    if (latest.atMs - sample.atMs >= minSpanMs) {
      earliest = sample;
      break;
    }
  }

  if (!earliest) {
    return null;
  }

  const tokenDelta = latest.tokensDone - earliest.tokensDone;
  const elapsedMs = latest.atMs - earliest.atMs;
  if (tokenDelta <= 0n || elapsedMs <= 0) {
    return null;
  }

  return Number(tokenDelta) / (elapsedMs / 1000);
}

export function formatAnnotationTokenRate(tokensPerSecond: number): string {
  if (tokensPerSecond < 100) {
    return "under 100 tokens/s";
  }
  const rounded = Math.round(tokensPerSecond / 100) * 100;
  return `${formatNumber(rounded)} tokens/s`;
}

export function annotationHeartbeatLine(
  progress: AnnotationCacheBuildProgress,
  samples: readonly AnnotationTokenProgressSample[],
): string | null {
  if (progress.current_phase.type !== "Annotating") {
    return null;
  }

  const tokensPerSecond = estimateAnnotationTokenThroughput(samples);
  return tokensPerSecond === null
    ? "annotating – Estimating…"
    : `annotating – ${formatAnnotationTokenRate(tokensPerSecond)}`;
}
