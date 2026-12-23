/**
 * The few numbers of the Corpus screen that the core does not return as such.
 *
 * Each one follows from values that the core did return: text lengths, fitted coefficients and the
 * DP of the types on the map. Everything else on the screen is shown as the core gives it, and
 * nothing here reads the list of types.
 */
import type { CorpusOverviewVocabularyGrowth } from "../ipc";

export interface LorenzPoint {
  /** Share of the texts, from the shortest. */
  texts: number;
  /** Share of the tokens in those texts. */
  tokens: number;
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** Number of the longest texts that together hold at least half of the tokens. */
export function textsHoldingHalf(ascendingLengths: readonly number[]): number {
  const half = sum(ascendingLengths) / 2;
  let held = 0;
  let count = 0;
  while (held < half && count < ascendingLengths.length) {
    count += 1;
    held += ascendingLengths[ascendingLengths.length - count];
  }
  return count;
}

/** The Lorenz curve of text length, one point per text. */
export function lorenzCurve(ascendingLengths: readonly number[]): LorenzPoint[] {
  const total = sum(ascendingLengths);
  let held = 0;
  return ascendingLengths.map((length, index) => {
    held += length;
    return { texts: (index + 1) / ascendingLengths.length, tokens: held / total };
  });
}

/** Types that the growth line predicts after a number of tokens. */
export function predictedTypes(
  growth: Pick<CorpusOverviewVocabularyGrowth, "heapsK" | "heapsBeta">,
  tokens: number,
): number | null {
  return growth.heapsK === null || growth.heapsBeta === null
    ? null
    : growth.heapsK * tokens ** growth.heapsBeta;
}

/** Number of types in each of twenty equal intervals of DP. */
export function dispersionBars(dispersions: readonly number[], intervals = 20): number[] {
  const bars = Array<number>(intervals).fill(0);
  for (const dispersion of dispersions) {
    bars[Math.min(intervals - 1, Math.floor(dispersion * intervals))] += 1;
  }
  return bars;
}

export interface LengthMoments {
  mean: number;
  /** Population standard deviation. */
  deviation: number;
  /** Sum of the squared shares of the tokens. */
  squaredShares: number;
}

export function lengthMoments(lengths: readonly number[]): LengthMoments {
  const total = sum(lengths);
  const mean = total / lengths.length;
  return {
    mean,
    deviation: Math.sqrt(sum(lengths.map((length) => (length - mean) ** 2)) / lengths.length),
    squaredShares: sum(lengths.map((length) => (length / total) ** 2)),
  };
}

export const maximumEntropy = (types: number): number => Math.log2(types);

export const naturalLogarithm = (coefficient: number): number => Math.log(coefficient);

/** The highest DP that the corpus allows: one minus the share of its shortest text. */
export const maximumDispersion = (shortestText: number, tokens: number): number => 1 - shortestText / tokens;
