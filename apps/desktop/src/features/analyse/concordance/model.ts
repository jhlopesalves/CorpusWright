/**
 * Defines Concordance query defaults, normalisation, labels, and presentation models.
 *
 * Backend search and collocation semantics remain Rust-owned; these helpers keep every card aligned
 * on the same query identity and units.
 */
import type { ConcordanceCollocateRow } from "../../../generated/ConcordanceCollocateRow.js";
import type { ConcordanceCollocationDirection } from "../../../generated/ConcordanceCollocationDirection.js";
import type { ConcordanceCollocationMeasure } from "../../../generated/ConcordanceCollocationMeasure.js";
import type { ConcordanceCollocationSortKey } from "../../../generated/ConcordanceCollocationSortKey.js";
import type { ConcordanceExpansionResult } from "../../../generated/ConcordanceExpansionResult.js";
import type { ConcordanceProgress } from "../../../generated/ConcordanceProgress.js";
import type { ConcordanceRow } from "../../../generated/ConcordanceRow.js";
import type { ConcordanceSortKey } from "../../../generated/ConcordanceSortKey.js";
import type { SortDirection } from "../../../generated/SortDirection.js";

export const CONCORDANCE_MIN_WINDOW = 1;
export const CONCORDANCE_DEFAULT_WINDOW = 10;
export const CONCORDANCE_MAX_WINDOW = 20;
export const CONCORDANCE_EXPANSION_WINDOW = 40;
export const CONCORDANCE_MIN_PAGE_SIZE = 1;
export const CONCORDANCE_DEFAULT_PAGE_SIZE = 24;
export const CONCORDANCE_MAX_PAGE_SIZE = 500;
export const DEFAULT_CONCORDANCE_SORT_KEYS: ConcordanceSortKey[] = ["right1", "right2", "right3"];
export const CONCORDANCE_NO_QUERY_MESSAGE = "Enter a word or phrase to see concordance lines.";
export const CONCORDANCE_NO_HITS_MESSAGE =
  "No concordance lines found for this query in the selected files.";
export const CONCORDANCE_COLUMNS = ["File", "Left context", "Node", "Right context"] as const;
export const CONCORDANCE_COLLOCATION_MIN_SPAN = 1;
export const CONCORDANCE_COLLOCATION_DEFAULT_SPAN = 5;
export const CONCORDANCE_COLLOCATION_MAX_SPAN = 20;
export const CONCORDANCE_COLLOCATION_DEFAULT_FLOOR = 5;
export const CONCORDANCE_COLLOCATION_LIMIT = 500;
export const CONCORDANCE_COLLOCATION_INITIAL_ROWS = 10;
export const CONCORDANCE_COLLOCATION_SHOW_MORE_STEP = 25;
export const CONCORDANCE_COLLOCATION_NO_QUERY_MESSAGE =
  "Enter a word or phrase to build a collocate profile.";
export const CONCORDANCE_COLLOCATION_NO_ROWS_MESSAGE =
  "No collocates above the current floors.";
export const CONCORDANCE_COLLOCATION_NOT_COMPUTED_MESSAGE =
  "The collocate profile has not been computed yet.";
export const CONCORDANCE_COLLOCATION_STALE_MESSAGE =
  "Update the collocate profile for the current query.";
export const DEFAULT_CONCORDANCE_COLLOCATION_MEASURE: ConcordanceCollocationMeasure = "g2";
export const DEFAULT_CONCORDANCE_COLLOCATION_SORT_KEY: ConcordanceCollocationSortKey = "association";
export const DEFAULT_CONCORDANCE_COLLOCATION_SORT_DIRECTION: SortDirection = "desc";

export const CONCORDANCE_SORT_OPTIONS: Array<{ value: ConcordanceSortKey; label: string }> = [
  { value: "filePosition", label: "File/position" },
  { value: "node", label: "Node" },
  { value: "left1", label: "1L" },
  { value: "left2", label: "2L" },
  { value: "left3", label: "3L" },
  { value: "right1", label: "1R" },
  { value: "right2", label: "2R" },
  { value: "right3", label: "3R" },
];

export const CONCORDANCE_COLLOCATION_MEASURE_OPTIONS: Array<{
  value: ConcordanceCollocationMeasure;
  label: string;
}> = [
  { value: "mi", label: "MI" },
  { value: "mi3", label: "MI³" },
  { value: "tScore", label: "t-score" },
  { value: "zScore", label: "z-score" },
  { value: "g2", label: "G² (window table)" },
  { value: "logRatio", label: "log ratio (window)" },
];

export const CONCORDANCE_COLLOCATION_SORT_OPTIONS: Array<{
  value: ConcordanceCollocationSortKey;
  label: string;
  notation: string;
  title: string;
}> = [
  {
    value: "nearQuery",
    label: "Near query",
    notation: "O11",
    title: "Co-occurrences within the selected span; O11",
  },
  {
    value: "corpusFrequency",
    label: "Corpus frequency",
    notation: "f_c",
    title: "Total frequency of the collocate in scope; f_c",
  },
  {
    value: "association",
    label: "Association",
    notation: "",
    title: "Association score for the active measure",
  },
];

export function normaliseConcordanceQuery(value: string): string {
  return value.trim();
}

export function formatConcordanceProgress(progress: ConcordanceProgress | null): string {
  if (!progress) {
    return "Searching…";
  }
  const percent = progress.filesTotal > 0 ? Math.round((progress.filesDone / progress.filesTotal) * 100) : 0;
  let phaseText = "Searching";
  if (progress.currentPhase === "buildingIndex") {
    phaseText = "Reading index";
  } else if (progress.currentPhase === "searching") {
    phaseText = "Searching";
  } else if (progress.currentPhase === "aggregatingCollocations") {
    phaseText = "Aggregating collocates";
  }
  return `${phaseText}… ${percent}%`;
}

export function concordanceRowText(tokens: string[]): string {
  return tokens.join(" ");
}

/** Preserve punctuation and spacing around the unchanged analytical word tokens. */
export function concordanceContextGaps(tokens: string[], displayText?: string | null): string[] {
  const fallback = [...tokens.map((_, index) => index === 0 ? "" : " "), ""];
  if (displayText == null) return fallback;
  const gaps: string[] = [];
  let cursor = 0;
  for (const token of tokens) {
    const start = displayText.indexOf(token, cursor);
    if (start < 0) return fallback;
    gaps.push(displayText.slice(cursor, start));
    cursor = start + token.length;
  }
  gaps.push(displayText.slice(cursor));
  return gaps;
}

export function concordanceCollocateEvidenceDomId(surface: string): string {
  const codePoints = Array.from(surface, (character) =>
    character.codePointAt(0)!.toString(16).padStart(6, "0")
  );
  return `concordance-collocate-evidence-${codePoints.join("-") || "empty"}`;
}

/** Mirrors the rule of the core, `type_key`: NFC, one kind of apostrophe and, without case, lower case. */
export function typeKey(form: string, caseSensitive: boolean): string {
  const composed = form.normalize("NFC");
  return (caseSensitive ? composed : composed.toLowerCase().normalize("NFC"))
    .replace(/[\u2018\u2019\u02BC\uFF07]/g, "'");
}

export interface ConcordanceContextTokenSegment {
  text: string;
  collocate: boolean;
}

export function concordanceContextTokenSegments(
  tokens: string[],
  activeFilter: string | null,
  caseSensitive: boolean,
): ConcordanceContextTokenSegment[] {
  const filterKey = activeFilter === null ? null : typeKey(activeFilter, caseSensitive);
  return tokens.map((token) => ({
    text: token,
    collocate: filterKey !== null && typeKey(token, caseSensitive) === filterKey,
  }));
}

export function clampConcordanceWindow(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return CONCORDANCE_DEFAULT_WINDOW;
  }
  return Math.min(CONCORDANCE_MAX_WINDOW, Math.max(CONCORDANCE_MIN_WINDOW, Math.trunc(value)));
}

export function clampConcordancePageSize(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return CONCORDANCE_DEFAULT_PAGE_SIZE;
  }
  return Math.min(
    CONCORDANCE_MAX_PAGE_SIZE,
    Math.max(CONCORDANCE_MIN_PAGE_SIZE, Math.trunc(value)),
  );
}

export function concordanceSortLabel(sortKey: ConcordanceSortKey): string {
  return CONCORDANCE_SORT_OPTIONS.find((option) => option.value === sortKey)?.label ?? "File/position";
}

function formatConcordanceCount(value: number): string {
  return value.toLocaleString();
}

export function concordanceLinesCardStatsText(options: {
  windowTokens: number;
  sortKeys: ConcordanceSortKey[];
  shown: number;
  totalHits: number;
  contextFilter: string | null;
}): string {
  const sortLabels = options.sortKeys.map(concordanceSortLabel);
  const sortText = sortLabels.length === 1
    ? `${sortLabels[0]![0]!.toLowerCase()}${sortLabels[0]!.slice(1)}`
    : sortLabels.join(" / ");
  const parts = [
    `window ${options.windowTokens}L–${options.windowTokens}R`,
    sortText,
  ];
  if (options.contextFilter !== null) parts.push(`context “${options.contextFilter}”`);
  parts.push(`showing ${formatConcordanceCount(options.shown)} of ${formatConcordanceCount(options.totalHits)}`);
  return parts.join(" · ");
}

export function concordanceCollocatesCardStatsText(options: {
  span: number;
  direction: ConcordanceCollocationDirection;
  measure: ConcordanceCollocationMeasure;
  minimumFrequency: number;
  shown: number;
  loadedRows: number;
  totalCandidates: number;
}): string {
  const spanText = options.direction === "left"
    ? `${options.span}L`
    : options.direction === "right"
      ? `${options.span}R`
      : `${options.span}L–${options.span}R`;
  const parts = [
    `span ${spanText}`,
    concordanceCollocationMeasureLabel(options.measure),
    `min freq ${formatConcordanceCount(options.minimumFrequency)}`,
  ];
  if (options.totalCandidates > options.loadedRows) {
    parts.push(
      `showing ${formatConcordanceCount(options.shown)} of ${formatConcordanceCount(options.loadedRows)} available rows`,
      `${formatConcordanceCount(options.totalCandidates)} qualifying collocates`,
    );
  } else {
    parts.push(`showing ${formatConcordanceCount(options.shown)} of ${formatConcordanceCount(options.totalCandidates)}`);
  }
  return parts.join(" · ");
}

export function concordanceDistributionCardStatsText(options: {
  documentsWithHits: number;
  selectedDocumentsTotal: number;
  shown: number;
  totalDocuments: number;
}): string {
  return `${formatConcordanceCount(options.documentsWithHits)} of ${formatConcordanceCount(options.selectedDocumentsTotal)} documents with hits · showing ${formatConcordanceCount(options.shown)} of ${formatConcordanceCount(options.totalDocuments)}`;
}

export type ConcordanceSortLevel = 1 | 2 | 3 | null;
export type ConcordanceContextSortKey = Exclude<ConcordanceSortKey, "filePosition" | "node">;

export interface ConcordanceContextSortLevels {
  left: ConcordanceSortLevel[];
  right: ConcordanceSortLevel[];
}

export function concordanceSortSequence(
  primary: ConcordanceSortKey,
  secondary: ConcordanceContextSortKey | "" = "",
  tertiary: ConcordanceContextSortKey | "" = "",
): ConcordanceSortKey[] {
  if (primary === "filePosition" || primary === "node") return [primary];
  const ordered: ConcordanceSortKey[] = [];
  for (const key of [primary, secondary, tertiary]) {
    if (key !== "" && !ordered.includes(key)) ordered.push(key);
  }
  return ordered;
}

export function concordanceContextSortLevels(
  sortKeys: ConcordanceSortKey[],
  leftLength: number,
  rightLength: number,
): ConcordanceContextSortLevels {
  const left = Array<ConcordanceSortLevel>(leftLength).fill(null);
  const right = Array<ConcordanceSortLevel>(rightLength).fill(null);
  for (const [index, sortKey] of sortKeys.entries()) {
    const match = /^(left|right)([123])$/.exec(sortKey);
    if (!match || index > 2) continue;
    const distance = Number.parseInt(match[2]!, 10) - 1;
    const level = (index + 1) as 1 | 2 | 3;
    if (match[1] === "left") {
      const tokenIndex = leftLength - distance - 1;
      if (tokenIndex >= 0) left[tokenIndex] = level;
    } else if (distance < rightLength) {
      right[distance] = level;
    }
  }
  return { left, right };
}

export function concordanceMiddleEllipsis(value: string, maximumLength = 28): string {
  if (value.length <= maximumLength || maximumLength < 5) return value;
  const remaining = maximumLength - 1;
  const startLength = Math.ceil(remaining / 2);
  const endLength = Math.floor(remaining / 2);
  return `${value.slice(0, startLength)}…${value.slice(value.length - endLength)}`;
}

export function concordanceCollocationMeasureLabel(
  measure: ConcordanceCollocationMeasure,
): string {
  return CONCORDANCE_COLLOCATION_MEASURE_OPTIONS.find((option) => option.value === measure)?.label ?? measure;
}

export type ConcordanceStrengthDirection = "negative" | "zero" | "positive" | "nonNegative";

export interface ConcordanceStrengthBarModel {
  signed: boolean;
  direction: ConcordanceStrengthDirection;
  magnitudePercent: number;
}

export function concordanceCollocationMeasureIsSigned(
  measure: ConcordanceCollocationMeasure,
): boolean {
  return measure === "mi"
    || measure === "mi3"
    || measure === "tScore"
    || measure === "zScore"
    || measure === "logRatio";
}

export function concordanceCollocationStrengthBar(
  value: number | null,
  measure: ConcordanceCollocationMeasure,
  loadedScores: Array<number | null>,
): ConcordanceStrengthBarModel | null {
  if (value === null || !Number.isFinite(value)) return null;
  const finite = loadedScores.filter((score): score is number => score !== null && Number.isFinite(score));
  const signed = concordanceCollocationMeasureIsSigned(measure);
  const maximum = signed
    ? Math.max(0, ...finite.map((score) => Math.abs(score)))
    : Math.max(0, ...finite);
  const magnitudePercent = maximum === 0
    ? 0
    : Math.min(100, Math.abs(value) / maximum * 100);
  const direction: ConcordanceStrengthDirection = signed
    ? value < 0
      ? "negative"
      : value > 0
        ? "positive"
        : "zero"
    : "nonNegative";
  return { signed, direction, magnitudePercent };
}

export function nextConcordanceCollocateDisplayCount(
  current: number,
  loadedRows: number,
): number {
  return Math.min(loadedRows, Math.max(CONCORDANCE_COLLOCATION_INITIAL_ROWS, current) + CONCORDANCE_COLLOCATION_SHOW_MORE_STEP);
}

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
  const boundedSpan = clampConcordanceCollocationSpan(span);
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
  const boundedSpan = clampConcordanceCollocationSpan(span);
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

export function concordanceCollocationDirectionLabel(
  direction: ConcordanceCollocationDirection,
): string {
  switch (direction) {
    case "left":
      return "left";
    case "right":
      return "right";
    case "both":
      return "both sides";
  }
}

export function concordanceCollocationExplanation(
  query: string,
  span: number,
  direction: ConcordanceCollocationDirection,
  measure: ConcordanceCollocationMeasure,
): string {
  const directionText = concordanceCollocationDirectionLabel(direction);
  return `Collocates near "${query}" · ${span.toLocaleString()}-token window · ${directionText} · ranked by ${concordanceCollocationMeasureLabel(measure)}`;
}

/** The occurrences of the query, the tokens near them, and all the tokens that they are compared with. */
export function concordanceCollocationCounts({ fNode, r1, n }: { fNode: number; r1: number; n: number }): string {
  const counted = (value: number, noun: string): string => `${value.toLocaleString()} ${noun}${value === 1 ? "" : "s"}`;
  return `${counted(fNode, "occurrence")}, ${counted(r1, "token")} in the windows, ${counted(n, "token")} outside the query`;
}

export function clampConcordanceCollocationSpan(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return CONCORDANCE_COLLOCATION_DEFAULT_SPAN;
  }
  return Math.min(
    CONCORDANCE_COLLOCATION_MAX_SPAN,
    Math.max(CONCORDANCE_COLLOCATION_MIN_SPAN, Math.trunc(value)),
  );
}

export function clampConcordanceCollocationFloor(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return CONCORDANCE_COLLOCATION_DEFAULT_FLOOR;
  }
  return Math.trunc(value);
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

export function concordanceDistributionMagnitudePercent(
  value: number,
  maximum: number,
): number {
  if (!Number.isFinite(value) || !Number.isFinite(maximum) || maximum <= 0) return 0;
  return Math.min(100, Math.max(0, value / maximum * 100));
}

export function concordanceSummaryText(result: {
  query: string;
  totalHits: number;
  documentsWithHits: number;
  selectedDocumentsTotal: number;
  topDocumentShare: number;
  dp: number;
}): string {
  return `${result.query} · ${concordanceSummaryMetricsText(result)}`;
}

export function concordanceSummaryMetricsText(result: {
  totalHits: number;
  documentsWithHits: number;
  selectedDocumentsTotal: number;
  topDocumentShare: number;
  dp: number;
}): string {
  const rangePct = concordanceRangePercent(result).toFixed(1);
  const topFilePct = (result.topDocumentShare * 100).toFixed(1);
  return `${result.totalHits.toLocaleString()} hits · ${result.documentsWithHits.toLocaleString()} / ${result.selectedDocumentsTotal.toLocaleString()} files · range ${rangePct}% · top file ${topFilePct}% · DP ${result.dp.toFixed(2)}`;
}

export function concordanceCollocationScore(
  row: ConcordanceCollocateRow,
  measure: ConcordanceCollocationMeasure,
): number | null {
  switch (measure) {
    case "mi":
      return row.mi;
    case "mi3":
      return row.mi3;
    case "tScore":
      return row.tScore;
    case "zScore":
      return row.zScore;
    case "g2":
      return row.g2;
    case "logRatio":
      return row.logRatio;
  }
}

export function concordanceCollocationSortHeaderLabel(
  sortKey: ConcordanceCollocationSortKey,
  measure: ConcordanceCollocationMeasure,
): string {
  if (sortKey === "association") {
    return `Association: ${concordanceCollocationMeasureLabel(measure)}`;
  }
  return CONCORDANCE_COLLOCATION_SORT_OPTIONS.find((option) => option.value === sortKey)?.label
    ?? "Association";
}

export interface ConcordanceExpansionStateSnapshot {
  key: string | null;
  pending: boolean;
  error: string | null;
  result: ConcordanceExpansionResult | null;
}

export interface ConcordanceExpansionViewModel {
  expanded: boolean;
  ariaExpanded: "true" | "false";
  status: "collapsed" | "loading" | "error" | "ready";
  message: string;
  leftText: string;
  nodeText: string;
  rightText: string;
}

export function concordanceRowExpansionKey(
  row: Pick<ConcordanceRow, "documentIndex" | "tokenIndex" | "nodeTokenLength">,
): string {
  return `${row.documentIndex}:${row.tokenIndex}:${row.nodeTokenLength}`;
}

export function toggleConcordanceExpansionKey(
  currentKey: string | null,
  rowKey: string,
): string | null {
  return currentKey === rowKey ? null : rowKey;
}

export function concordanceExpansionViewModel(
  rowKey: string,
  state: ConcordanceExpansionStateSnapshot,
): ConcordanceExpansionViewModel {
  if (state.key !== rowKey) {
    return {
      expanded: false,
      ariaExpanded: "false",
      status: "collapsed",
      message: "",
      leftText: "",
      nodeText: "",
      rightText: "",
    };
  }
  if (state.pending) {
    return {
      expanded: true,
      ariaExpanded: "true",
      status: "loading",
      message: "Loading wider context…",
      leftText: "",
      nodeText: "",
      rightText: "",
    };
  }
  if (state.error) {
    return {
      expanded: true,
      ariaExpanded: "true",
      status: "error",
      message: state.error,
      leftText: "",
      nodeText: "",
      rightText: "",
    };
  }
  if (state.result) {
    return {
      expanded: true,
      ariaExpanded: "true",
      status: "ready",
      message: "",
      leftText: state.result.leftText ?? concordanceRowText(state.result.leftContext),
      nodeText: state.result.nodeText ?? state.result.nodeTokens.join(" "),
      rightText: state.result.rightText ?? concordanceRowText(state.result.rightContext),
    };
  }
  return {
    expanded: true,
    ariaExpanded: "true",
    status: "loading",
    message: "Loading wider context…",
    leftText: "",
    nodeText: "",
    rightText: "",
  };
}
