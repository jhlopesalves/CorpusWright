/**
 * Where everything on the map goes: axes, one mark per type, and the words that fit.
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
}

export interface MapWord {
  index: number;
  x: number;
  y: number;
  size: number;
  box: { x: number; y: number; width: number; height: number };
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
  words: MapWord[];
}

/** One minus DP is drawn on a logarithmic scale, which needs a value above zero. */
const LOWEST_EVENNESS = 1e-5;
const DISPERSION_LINES = [0, 0.2, 0.5, 0.8, 0.9, 0.95, 0.99, 0.995, 0.999];

export function layOutMap({ map, width, height, scale, measure }: MapRequest): MapLayout {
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

  const layout = { width, height, area, frequencies, dispersions, x, y, radius, opacity, shade, words: [] as MapWord[] };
  placeWords(layout, map, scale, measure);
  return layout;
}

/** Write the most frequent types, then the ends and the middle of each column, wherever they fit. */
function placeWords(
  layout: MapLayout,
  map: VocabularyMap,
  scale: number,
  measure: MapRequest["measure"],
): void {
  const { area, words, x, y } = layout;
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
      if (outside || words.some((other) => overlap(box, other.box))) continue;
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

function overlap(a: MapWord["box"], b: MapWord["box"]): boolean {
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
