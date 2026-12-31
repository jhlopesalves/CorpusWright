/** Collocates by how often they stand near the query and how much more often than elsewhere. */
import type { ConcordanceCollocateRow } from "../ipc";
import { text } from "../corpus/axes";
import type { Drawing, FigurePoint } from "../corpus/figures";
import { decimal, spread, whole } from "../corpus/format";
import { svg } from "../corpus/markup";
import { WORD_RADIUS, wordMark } from "../marks";
import type { Measure } from "./asks";
import { passesPlotReference, measureName, score } from "./measures";

/** The extremes of all the collocates. They set the axes, which the measure does not move. */
export interface Extent {
  leastNear: number;
  mostNear: number;
  leastRatio: number;
  mostRatio: number;
}

export interface ChartSize {
  width: number;
  height: number;
  scale: number;
}

type Box = [x: number, y: number, width: number, height: number];

export interface CollocatesDrawing extends Drawing {
  /** Where each word is written, by the place of its point. */
  names: Map<number, Box>;
  words: Map<string, SVGGElement>;
}

/** A dot answers the pointer from so many pixels away. */
const REACH = 14;
/** The words named at most. */
const MOST_NAMES = 130;
const COUNT_TICKS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 200_000, 500_000, 1_000_000];

/** The collocates that the chart can place. */
export const isPlaced = ({ logRatio, g2, o11 }: ConcordanceCollocateRow): boolean => o11 > 0 && logRatio !== null && Number.isFinite(logRatio) && g2 !== null && Number.isFinite(g2);

export function extentOf(rows: readonly ConcordanceCollocateRow[]): Extent | null {
  const placed = rows.filter(isPlaced);
  if (placed.length === 0) return null;
  const extent: Extent = { leastNear: Infinity, mostNear: 0, leastRatio: Infinity, mostRatio: -Infinity };
  for (const { o11, logRatio } of placed) {
    extent.leastNear = Math.min(extent.leastNear, o11);
    extent.mostNear = Math.max(extent.mostNear, o11);
    extent.leastRatio = Math.min(extent.leastRatio, logRatio!);
    extent.mostRatio = Math.max(extent.mostRatio, logRatio!);
  }
  return extent;
}

const overlaps = (one: Box, other: Box): boolean =>
  one[0] < other[0] + other[2] && one[0] + one[2] > other[0] && one[1] < other[1] + other[3] && one[1] + one[3] > other[1];

export function drawCollocates(
  rows: readonly ConcordanceCollocateRow[],
  extent: Extent,
  measure: Measure,
  within: string,
  { width, height, scale }: ChartSize,
  widthOf: (word: string, size: number) => number,
): CollocatesDrawing {
  const left = 46 * scale;
  const right = width - 20 * scale;
  const top = 30 * scale;
  const floor = height - 44 * scale;
  const least = extent.leastNear * 0.92;
  const most = extent.mostNear * 1.15;
  const highest = Math.max(0.5, extent.mostRatio + 0.35);
  const lowest = Math.min(-0.5, extent.leastRatio - 0.2);
  const atX = (near: number): number => left + Math.log(near / least) / Math.log(most / least) * (right - left);
  const atY = (ratio: number): number => top + (highest - ratio) / (highest - lowest) * (floor - top);

  const marks: SVGElement[] = [];
  const step = highest - lowest > 9 ? 2 : 1;
  for (let ratio = Math.ceil(lowest / step) * step; ratio <= highest; ratio += step) {
    marks.push(
      svg("line", { class: "corpus-gridline", x1: left, x2: right, y1: atY(ratio), y2: atY(ratio), "stroke-width": ratio === 0 ? 2 : 1 }),
      text(left - 10 * scale, atY(ratio) + 4 * scale, decimal(ratio, 0), "end", "tick has-halo"),
    );
  }
  let written = -Infinity;
  for (const near of COUNT_TICKS.filter((value) => value < most && value >= least)) {
    const half = whole(near).length * 3.7 * scale;
    if (atX(near) - half < written + 8) continue;
    written = atX(near) + half;
    marks.push(text(atX(near), height - 22 * scale, whole(near), "middle", "tick has-halo"));
  }
  marks.push(
    text(right, height - 4 * scale, `Co-occurrences within ${within}`, "end", "tick has-halo"),
    text(left, 14 * scale, "Log ratio", "start", "tick has-halo"),
    text(right, atY(0) - 7 * scale, "Equal relative frequency inside and outside the window", "end", "tick has-halo"),
  );

  // Few co-occurrences give many words the same place, so those are spread a little to the sides.
  const worth = (row: ConcordanceCollocateRow): number => {
    const value = row[measure] ?? -Infinity;
    return measure === "g2" ? value * Math.sign(row.logRatio!) : value;
  };
  const placed = rows.filter(isPlaced).map((row) => ({
    row,
    x: atX(row.o11) + (row.o11 < 12 ? (spread(row.surface) - 0.5) * Math.min(9 * scale, atX(row.o11 + 1) - atX(row.o11)) : 0),
    y: atY(row.logRatio!),
  })).sort((one, other) => worth(other.row) - worth(one.row));

  // The words are named in the order of the measure, with some of the highest log ratios between them.
  const byRatio = placed.map((_, index) => index)
    .sort((one, other) => placed[other].row.logRatio! - placed[one].row.logRatio!).slice(0, 40);
  const turns = placed.flatMap((_, index) => index < byRatio.length ? [index, byRatio[index]] : [index]);
  const taken: Box[] = [[right - 330 * scale, atY(0) - 22 * scale, 330 * scale, 22 * scale]];
  const names = new Map<number, Box>();
  const labels = new Map<number, { x: number; y: number; size: number }>();
  for (const index of turns) {
    const { row, x, y } = placed[index];
    if (names.size > MOST_NAMES) break;
    if (names.has(index) || !passesPlotReference(row)) continue;
    const size = Math.min(27, 13 + Math.sqrt(row.g2!) * 0.42) * scale;
    const wide = widthOf(row.surface, size);
    for (const beside of [6, -wide - 6]) {
      const box: Box = [x + beside - 2, y - size * 0.55, wide + 5, size * 1.02];
      if (box[0] < left || box[0] + box[2] > width - 4 || box[1] < 22 * scale || taken.some((other) => overlaps(box, other))) continue;
      taken.push(box);
      names.set(index, box);
      labels.set(index, { x: x + beside, y: y + size * 0.3, size });
      break;
    }
  }

  const words = new Map<string, SVGGElement>();
  const points = placed.map(({ row, x, y }, index): FigurePoint => {
    const name = labels.get(index);
    const pale = !passesPlotReference(row);
    words.set(row.surface, svg("g", { class: pale ? "search-word is-pale" : "search-word", "font-size": name?.size },
      wordMark(x, y, pale, WORD_RADIUS[pale ? "pale" : "strong"] * scale),
      name ? svg("text", { class: "search-name has-halo", x: name.x, y: name.y }, row.surface) : null));
    return {
      x,
      y,
      word: row.surface,
      lines: [
        `Co-occurrences: ${whole(row.o11)}`,
        `Corpus frequency: ${whole(row.collocateFrequency)}`,
        `${measureName(measure)}: ${score(row, measure)}`,
        ...(measure === "g2" ? [`Log ratio: ${score(row, "logRatio")}`] : []),
      ],
    };
  });
  // Rare words are drawn last, over the dots of the frequent ones.
  marks.push(...placed.map(({ row }) => row).sort((one, other) => other.o11 - one.o11).map(({ surface }) => words.get(surface)!));
  return { width, height, marks, points, names, words };
}

/** The word under a position: its name or its dot. */
export function collocateAt({ names, points }: CollocatesDrawing, x: number, y: number): number | null {
  for (const [index, [left, top, width, height]] of names) {
    if (x >= left && x <= left + width && y >= top && y <= top + height) return index;
  }
  let best: number | null = null;
  let least = REACH;
  points.forEach((point, index) => {
    const distance = Math.hypot(point.x - x, point.y - y);
    if (distance >= least) return;
    least = distance;
    best = index;
  });
  return best;
}
