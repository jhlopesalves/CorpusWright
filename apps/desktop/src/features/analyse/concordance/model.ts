/**
 * What the former Concordance said of a list of collocates and Search does not: how the co-occurrences
 * divide between the two sides, the commonest position, the figure of each position in words, and the
 * counts that the measures rest on. No screen uses it at present.
 */
import type { ConcordanceCollocationDirection } from "../../../generated/ConcordanceCollocationDirection.js";

const MAX_SPAN = 20;

export type ConcordancePositionProfileMode = "shape" | "count";

export interface ConcordancePositionProfileBin {
  label: `${number}L` | `${number}R`;
  offset: number;
  count: number;
  share: number;
  value: number;
  ratio: number;
}

export interface ConcordancePositionProfileSummary {
  leftTotal: number;
  rightTotal: number;
  positionalTotal: number;
  leftShare: number;
  rightShare: number;
  dominantOffset: ConcordancePositionProfileBin["label"] | null;
  dominantCount: number;
  dominantShare: number;
}

export interface ConcordancePositionProfile {
  bins: ConcordancePositionProfileBin[];
  summary: ConcordancePositionProfileSummary;
}

interface ConcordancePositionCounts {
  left: number[];
  right: number[];
}

function safePositionCount(values: number[], distance: number): number {
  const value = values[distance - 1] ?? 0;
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

export function concordanceCollocatePositionBins(
  left: number[],
  right: number[],
  span: number,
  direction: ConcordanceCollocationDirection,
): Array<Omit<ConcordancePositionProfileBin, "share" | "value" | "ratio">> {
  const boundedSpan = Math.min(MAX_SPAN, Math.max(1, Math.trunc(span)));
  const leftActive = direction === "left" || direction === "both";
  const rightActive = direction === "right" || direction === "both";
  const bins: Array<Omit<ConcordancePositionProfileBin, "share" | "value" | "ratio">> = [];
  if (leftActive) {
    for (let distance = boundedSpan; distance >= 1; distance -= 1) {
      bins.push({
        label: `${distance}L`,
        offset: -distance,
        count: safePositionCount(left, distance),
      });
    }
  }
  if (rightActive) {
    for (let distance = 1; distance <= boundedSpan; distance += 1) {
      bins.push({
        label: `${distance}R`,
        offset: distance,
        count: safePositionCount(right, distance),
      });
    }
  }
  return bins;
}

function concordancePositionProfileValue(
  count: number,
  positionalTotal: number,
  mode: ConcordancePositionProfileMode,
): number {
  if (mode === "count") return count;
  return positionalTotal === 0 ? 0 : count / positionalTotal;
}

export function concordancePositionProfileDomain(
  rows: Array<{ positionCounts: ConcordancePositionCounts }>,
  span: number,
  direction: ConcordanceCollocationDirection,
  mode: ConcordancePositionProfileMode,
): number {
  let domain = 0;
  for (const row of rows) {
    const bins = concordanceCollocatePositionBins(
      row.positionCounts.left,
      row.positionCounts.right,
      span,
      direction,
    );
    const positionalTotal = bins.reduce((total, bin) => total + bin.count, 0);
    for (const bin of bins) {
      domain = Math.max(domain, concordancePositionProfileValue(bin.count, positionalTotal, mode));
    }
  }
  return domain;
}

export function concordanceCollocatePositionProfile(
  positionCounts: ConcordancePositionCounts,
  span: number,
  direction: ConcordanceCollocationDirection,
  mode: ConcordancePositionProfileMode,
  domain: number,
): ConcordancePositionProfile {
  const rawBins = concordanceCollocatePositionBins(
    positionCounts.left,
    positionCounts.right,
    span,
    direction,
  );
  const leftTotal = rawBins
    .filter((bin) => bin.offset < 0)
    .reduce((total, bin) => total + bin.count, 0);
  const rightTotal = rawBins
    .filter((bin) => bin.offset > 0)
    .reduce((total, bin) => total + bin.count, 0);
  const positionalTotal = leftTotal + rightTotal;
  const validDomain = Number.isFinite(domain) ? Math.max(0, domain) : 0;
  const bins = rawBins.map((bin): ConcordancePositionProfileBin => {
    const share = positionalTotal === 0 ? 0 : bin.count / positionalTotal;
    const value = concordancePositionProfileValue(bin.count, positionalTotal, mode);
    return {
      ...bin,
      share,
      value,
      ratio: validDomain === 0 ? 0 : Math.min(1, Math.max(0, value / validDomain)),
    };
  });
  const dominant = bins.reduce<ConcordancePositionProfileBin | null>(
    (current, bin) => bin.count > (current?.count ?? 0) ? bin : current,
    null,
  );
  return {
    bins,
    summary: {
      leftTotal,
      rightTotal,
      positionalTotal,
      leftShare: positionalTotal === 0 ? 0 : leftTotal / positionalTotal,
      rightShare: positionalTotal === 0 ? 0 : rightTotal / positionalTotal,
      dominantOffset: dominant?.label ?? null,
      dominantCount: dominant?.count ?? 0,
      dominantShare: dominant?.share ?? 0,
    },
  };
}

function formatPositionProfilePercent(value: number): string {
  return `${(value * 100).toLocaleString(undefined, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })}%`;
}

export function concordancePositionProfileSummaryText(
  summary: ConcordancePositionProfileSummary,
  direction: ConcordanceCollocationDirection,
): string {
  if (direction === "left") {
    return `L ${summary.leftTotal.toLocaleString()} occurrences`;
  }
  if (direction === "right") {
    return `R ${summary.rightTotal.toLocaleString()} occurrences`;
  }
  return `L ${formatPositionProfilePercent(summary.leftShare)} · R ${formatPositionProfilePercent(summary.rightShare)}`;
}

export function concordancePositionProfileAxisLabels(
  span: number,
  direction: ConcordanceCollocationDirection,
): { full: string; compact: string } {
  const boundedSpan = Math.min(MAX_SPAN, Math.max(1, Math.trunc(span)));
  const left = Array.from({ length: boundedSpan }, (_, index) => `${boundedSpan - index}L`);
  const right = Array.from({ length: boundedSpan }, (_, index) => `${index + 1}R`);
  const compactLeft = boundedSpan === 1 ? "1L" : `${boundedSpan}L…1L`;
  const compactRight = boundedSpan === 1 ? "1R" : `1R…${boundedSpan}R`;
  if (direction === "left") {
    return { full: `${left.join(" ")} | node`, compact: `${compactLeft} | node` };
  }
  if (direction === "right") {
    return { full: `node | ${right.join(" ")}`, compact: `node | ${compactRight}` };
  }
  return {
    full: `${left.join(" ")} | node | ${right.join(" ")}`,
    compact: `${compactLeft} | node | ${compactRight}`,
  };
}

export function concordancePositionProfileTooltip(
  bin: ConcordancePositionProfileBin,
  mode: ConcordancePositionProfileMode,
  domain: number,
): string {
  const domainText = mode === "shape"
    ? `${formatPositionProfilePercent(domain)} maximum positional share across loaded rows`
    : `${domain.toLocaleString()} maximum offset count across loaded rows`;
  return `${bin.label}: ${bin.count.toLocaleString()} occurrences · ${formatPositionProfilePercent(bin.share)} of this collocate's positional occurrences · ${mode === "shape" ? "Shape" : "Count"} mode · shared scale: ${domainText}`;
}

export function concordancePositionProfileAccessibleText(
  surface: string,
  profile: ConcordancePositionProfile,
  mode: ConcordancePositionProfileMode,
  domain: number,
): string {
  const summary = profile.summary;
  const dominant = summary.dominantOffset === null
    ? "no dominant offset"
    : `dominant offset ${summary.dominantOffset}, ${summary.dominantCount.toLocaleString()} occurrences, ${formatPositionProfilePercent(summary.dominantShare)}`;
  const domainText = mode === "shape"
    ? `${formatPositionProfilePercent(domain)} maximum positional share across all loaded rows`
    : `${domain.toLocaleString()} maximum offset count across all loaded rows`;
  return `${surface} position profile in ${mode === "shape" ? "Shape" : "Count"} mode. Left ${summary.leftTotal.toLocaleString()} occurrences, ${formatPositionProfilePercent(summary.leftShare)}; right ${summary.rightTotal.toLocaleString()} occurrences, ${formatPositionProfilePercent(summary.rightShare)}; ${dominant}. Shared scale: ${domainText}. Offsets: ${profile.bins.map((bin) => `${bin.label} ${bin.count.toLocaleString()}`).join(", ")}.`;
}

/** The occurrences of the query, the tokens near them, and all the tokens that they are compared with. */
export function concordanceCollocationCounts({ fNode, r1, n }: { fNode: number; r1: number; n: number }): string {
  const counted = (value: number, noun: string): string => `${value.toLocaleString()} ${noun}${value === 1 ? "" : "s"}`;
  return `${counted(fNode, "occurrence")}, ${counted(r1, "token")} in the windows, ${counted(n, "token")} outside the query`;
}

export function concordanceRangePercent(result: {
  documentsWithHits: number;
  selectedDocumentsTotal: number;
}): number {
  if (result.selectedDocumentsTotal <= 0) {
    return 0;
  }
  return result.documentsWithHits / result.selectedDocumentsTotal * 100;
}
