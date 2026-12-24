/**
 * Where everything on the map goes: axes, one mark per type, two lines of reference, and the words that fit.
 *
 * The screen draws the result on a canvas and the saved file draws it as SVG, so both agree.
 */
import type { VocabularyMap } from "../ipc";
import { spread, whole } from "./format.ts";

export interface MapRequest {
  map: VocabularyMap;
  width: number;
  height: number;
  /** Text size in relation to the default size. */
  scale: number;
  /** Width of a word at a size in pixels. */
  measure: (word: string, size: number) => number;
  /** Width of the name of a line at a size in pixels. */
  measureName: (name: string, size: number) => number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Written {
  x: number;
  y: number;
  size: number;
  box: Box;
}

export interface MapWord extends Written {
  index: number;
}

/** A value of DP that depends on frequency alone, drawn as a line across the map. */
export interface MapCurve extends Written {
  name: string;
  dashed: boolean;
  points: Array<[x: number, y: number]>;
}

export interface MapLine {
  at: number;
  label: string;
}

export interface MapLayout {
  width: number;
  height: number;
  area: { left: number; right: number; top: number; bottom: number };
  /** Vertical lines, at powers of ten of the frequency. */
  frequencies: MapLine[];
  /** Horizontal lines, at values of DP. */
  dispersions: MapLine[];
  x: Float64Array;
  y: Float64Array;
  radius: Float64Array;
  opacity: Float64Array;
  /** Place in the colour ramp, from 0 to 1. */
  shade: Float64Array;
  /** The lowest possible DP and the mean DP of random placement. None when all types have one frequency. */
  curves: MapCurve[];
  words: MapWord[];
}

/** One minus DP is drawn on a logarithmic scale, which needs a value above zero. */
const LOWEST_EVENNESS = 1e-5;
const NAME_SIZE = 12.5;
const DISPERSION_LINES = [0, 0.2, 0.5, 0.8, 0.9, 0.95, 0.99, 0.995, 0.999];

export function layOutMap({ map, width, height, scale, measure, measureName }: MapRequest): MapLayout {
  const count = map.tokens.length;
  const area = { left: 58 * scale, right: width - 18, top: 16 * scale, bottom: height - 34 * scale };
  const highest = Math.max(1.1, Math.log10(Math.max(10, map.frequencies[0] ?? 10)));
  const atFrequency = (frequency: number): number =>
    area.left + (Math.log10(frequency) - 1) / (highest - 1) * (area.right - area.left);

  let lowestDp = 1;
  let highestDp = 0;
  for (const dispersion of map.dispersions) {
    lowestDp = Math.min(lowestDp, dispersion);
    highestDp = Math.max(highestDp, dispersion);
  }
  for (const { lowestDispersion, randomDispersion } of map.dispersionReferences) {
    lowestDp = Math.min(lowestDp, lowestDispersion);
    highestDp = Math.max(highestDp, randomDispersion);
  }
  const evenness = (dispersion: number): number => Math.max(LOWEST_EVENNESS, 1 - dispersion);
  const upper = Math.log10(Math.min(1, evenness(lowestDp) * 1.12));
  const lower = Math.min(upper - 0.05, Math.log10(evenness(highestDp)));
  const atDispersion = (dispersion: number): number =>
    area.top + (upper - Math.log10(evenness(dispersion))) / (upper - lower) * (area.bottom - area.top);

  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const radius = new Float64Array(count);
  const opacity = new Float64Array(count);
  const shade = new Float64Array(count);
  for (let index = 0; index < count; index += 1) {
    const frequency = map.frequencies[index];
    const size = Math.log10(frequency);
    // Low frequencies are whole columns of types. They are spread within their own column.
    const offset = frequency < 60
      ? (spread(map.tokens[index]) - 0.5) * (atFrequency(frequency + 1) - atFrequency(frequency)) * 0.9
      : 0;
    x[index] = Math.min(area.right, atFrequency(frequency) + offset);
    y[index] = atDispersion(map.dispersions[index]);
    radius[index] = 1.15 + size * 0.62;
    opacity[index] = Math.min(0.9, 0.42 + (size - 1) * 0.45);
    shade[index] = Math.min(1, (y[index] - area.top) / (area.bottom - area.top) * 1.25);
  }

  const frequencies: MapLine[] = [];
  for (let power = 1; power <= Math.floor(highest); power += 1) {
    frequencies.push({ at: atFrequency(10 ** power), label: power === 1 ? "10 times" : whole(10 ** power) });
  }
  const dispersions = DISPERSION_LINES
    .map((dispersion) => ({ at: atDispersion(dispersion), label: dispersion === 0.5 ? "DP 0.5" : String(dispersion) }))
    .filter(({ at }) => at >= area.top - 1 && at <= area.bottom - 6)
    // On a low map the first two would be written over each other.
    .filter(({ at, label }) => label !== "0.2" || at - area.top >= 13 * scale);

  const layout: MapLayout = {
    width, height, area, frequencies, dispersions, x, y, radius, opacity, shade, curves: [], words: [],
  };
  if (map.dispersionReferences.length > 1) {
    const line = (value: "lowestDispersion" | "randomDispersion"): MapCurve["points"] => map.dispersionReferences
      .map((reference) => [Math.min(area.right, atFrequency(reference.frequency)), atDispersion(reference[value])]);
    const size = NAME_SIZE * scale;
    layout.curves.push(
      nameAbove(layout, line("lowestDispersion"), "Lowest possible DP", size, measureName),
      nameBelow(layout, line("randomDispersion"), "Random placement", size, measureName),
    );
  }
  placeWords(layout, map, scale, measure);
  return layout;
}

/** The heights of a line between two places: where it enters, where it leaves and every point between. */
function heightsBetween(points: MapCurve["points"], from: number, to: number): number[] {
  const at = (x: number): number => {
    const next = points.findIndex(([place]) => place >= x);
    if (next <= 0) return points[next === 0 ? 0 : points.length - 1][1];
    const [[x0, y0], [x1, y1]] = [points[next - 1], points[next]];
    return y0 + (y1 - y0) * (x - x0) / (x1 - x0 || 1);
  };
  return [at(from), at(to), ...points.filter(([x]) => x > from && x < to).map(([, y]) => y)];
}

/** No type can lie above the lowest possible DP, so the name of that line goes there. */
function nameAbove(
  { area }: MapLayout, points: MapCurve["points"], name: string, size: number, measure: MapRequest["measureName"],
): MapCurve {
  const width = measure(name, size) + 6;
  const [start, end] = [points[0][0], points[points.length - 1][0]];
  const beside = Math.max(start + 4, start + (end - start) * 0.3 - width);
  const x = Math.max(area.left + 4, Math.min(beside, area.right - width));
  const height = size * 1.06;
  const y = Math.min(...heightsBetween(points, x, x + width)) - size * 0.16 - height;
  return { name, dashed: false, points, x: x + 3, y: y + size * 0.8, size, box: { x, y, width, height } };
}

/** Types lie on both sides of random placement. Its name goes below, where it covers the fewest of them. */
function nameBelow(
  layout: MapLayout, points: MapCurve["points"], name: string, size: number, measure: MapRequest["measureName"],
): MapCurve {
  const { area } = layout;
  const width = measure(name, size) + 6;
  const height = size * 1.06;
  const start = Math.max(area.left + 4, Math.min(points[0][0] + 4, area.right - width));
  const room = Math.max(0, (points[points.length - 1][0] - start) * 0.8 - width);
  let best: Box | null = null;
  let fewest = Infinity;
  for (let step = 0; step <= 16; step += 1) {
    const x = start + room * step / 16;
    const y = Math.min(
      area.bottom - height, Math.max(...heightsBetween(points, x, x + width)) + size * 0.3,
    );
    let covered = 0;
    for (let index = 0; index < layout.x.length; index += 1) {
      if (layout.x[index] > x && layout.x[index] < x + width && layout.y[index] > y && layout.y[index] < y + height) covered += 1;
    }
    if (covered < fewest) {
      fewest = covered;
      best = { x, y, width, height };
    }
  }
  const box = best!;
  return { name, dashed: true, points, x: box.x + 3, y: box.y + size * 0.8, size, box };
}

/** Write the most frequent types, then the ends and the middle of each column, wherever they fit. */
function placeWords(
  layout: MapLayout,
  map: VocabularyMap,
  scale: number,
  measure: MapRequest["measure"],
): void {
  const { area, curves, words, x, y } = layout;
  const placed = new Set<number>();
  const place = (index: number, size: number): void => {
    if (placed.has(index)) return;
    const word = map.tokens[index];
    const wordWidth = measure(word, size);
    const positions = [
      [7, size * 0.32],
      [-wordWidth - 7, size * 0.32],
      [-wordWidth / 2, -8],
      [-wordWidth / 2, size + 4],
    ];
    for (const [dx, dy] of positions) {
      const box = { x: x[index] + dx - 3, y: y[index] + dy - size * 0.8, width: wordWidth + 6, height: size * 1.06 };
      const outside = box.x < area.left || box.x + box.width > layout.width - 2
        || box.y < 0 || box.y + box.height > area.bottom;
      if (outside || [...curves, ...words].some((other) => overlap(box, other.box))) continue;
      placed.add(index);
      words.push({ index, x: x[index] + dx, y: y[index] + dy, size, box });
      return;
    }
  };

  const columns = new Map<number, number[]>();
  map.tokens.forEach((token, index) => {
    if (token.length < 3) return;
    const column = Math.round(x[index] / 64);
    const members = columns.get(column);
    if (members) members.push(index);
    else columns.set(column, [index]);
  });
  for (let index = 0; index < Math.min(26, map.tokens.length); index += 1) place(index, 21 * scale);
  for (const members of [...columns.values()].reverse()) {
    members.sort((left, right) => y[right] - y[left]);
    const size = (14 + Math.min(6, Math.log10(map.frequencies[members[0]]) * 1.7)) * scale;
    for (const index of [...members.slice(0, 2), ...members.slice(-2)]) place(index, size);
    if (members.length > 8) place(members[members.length >> 1], 15 * scale);
  }
}

function overlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export type Direction = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

/** The nearest type in a direction: within 45 degrees of it, or the nearest beside it where there is none. */
export function nearestInDirection(layout: MapLayout, from: number, direction: Direction): number | null {
  const horizontal = direction === "ArrowLeft" || direction === "ArrowRight";
  const sign = direction === "ArrowRight" || direction === "ArrowDown" ? 1 : -1;
  // A type outside the direct path is only a way out where nothing lies on it.
  let onPath: number | null = null;
  let aside: number | null = null;
  let pathDistance = Infinity;
  let asideDistance = Infinity;
  for (let index = 0; index < layout.x.length; index += 1) {
    const dx = layout.x[index] - layout.x[from];
    const dy = layout.y[index] - layout.y[from];
    const along = (horizontal ? dx : dy) * sign;
    const across = Math.abs(horizontal ? dy : dx);
    if (index === from || along <= 0) continue;
    const distance = along + across * 2;
    if (across <= along) {
      if (distance < pathDistance) {
        pathDistance = distance;
        onPath = index;
      }
    } else if (along > 4 && distance < asideDistance) {
      asideDistance = distance;
      aside = index;
    }
  }
  return onPath ?? aside;
}

/** The type under the pointer: a mark within reach. */
export function nearestMark(layout: MapLayout, x: number, y: number, reach = 14): number | null {
  let best: number | null = null;
  let bestDistance = reach ** 2;
  for (let index = 0; index < layout.x.length; index += 1) {
    const distance = (layout.x[index] - x) ** 2 + (layout.y[index] - y) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

/** The type whose written word is under the pointer. */
export function wordAt(layout: MapLayout, x: number, y: number): number | null {
  const word = layout.words.find(({ box }) =>
    x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height);
  return word?.index ?? null;
}
