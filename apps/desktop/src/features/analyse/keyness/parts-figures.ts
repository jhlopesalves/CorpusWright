/** The figures of Key parts of speech. */
import { decadeTicks, evenTicks, text } from "../corpus/axes";
import { whole } from "../corpus/format";
import { svg } from "../corpus/markup";
import { textMark } from "../marks";
import { partOfSpeech } from "../words/names";
import type { KeynessPartResult } from "../../../generated/KeynessPartResult";
import type { KeynessPartsResult } from "../../../generated/KeynessPartsResult";
import type { KeynessPartsRow } from "../../../generated/KeynessPartsRow";

export type Side = "a" | "b";
export const sideOf = (row: KeynessPartsRow): Side => row.difference >= 0 ? "a" : "b";
export const signed = (value: number): string => value === 0 ? "0" : `${value > 0 ? "+" : "−"}${Math.abs(value)<0.5?Math.abs(value).toPrecision(3):whole(Math.abs(value))}`;
const digits = (value: number): string => value >= 100 ? whole(value) : value < 0.01 && value > 0 ? value.toPrecision(3) : value !== 1 && value.toFixed(2) === "1.00" ? String(value) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
/** How many times more frequent the class is on its side. */
export const timesOf = (row: KeynessPartsRow): string => row.ratio === null ? "only here" : digits(row.ratio >= 1 ? row.ratio : 1 / row.ratio);
export const intervalOf = (row: KeynessPartsRow): string => row.low === null || row.high === null ? ""
  : sideOf(row) === "a" ? `${digits(row.low)} to ${digits(row.high)}` : `${digits(1 / row.high)} to ${digits(1 / row.low)}`;

export interface PartsPlot { element: SVGSVGElement; rows: Map<string, SVGElement>; width: number; height: number; marks: SVGElement[] }

const line = (x1: number, y1: number, x2: number, y2: number, cls: string): SVGElement => svg("line", { x1, y1, x2, y2, class: cls });
const shorten = (name: string, letters: number): string => name.length > letters ? `${name.slice(0, letters - 1)}…` : name;

export function differencePlot(result: KeynessPartsResult, names: readonly [string, string], width: number, scale: number): PartsPlot {
  const narrow = width < 620 * scale, deep = (narrow ? 48 : 34) * scale, top = 58 * scale;
  const { rows } = result, height = top + rows.length * deep + 30 * scale;
  const label = narrow ? 0 : 186 * scale;
  // The second panel gives the ratio. On a narrow figure the ratio is written.
  const second = narrow ? 0 : Math.max(190 * scale, (width - label) * 0.33), gap = narrow ? 0 : 74 * scale;
  const from = label + (narrow ? 62 * scale : 58 * scale), to = narrow ? width - 104 * scale : width - second - gap;
  let lowest = Math.min(0, ...rows.map((row) => Math.min(row.difference, row.differenceLow ?? 0)));
  let highest = Math.max(0, ...rows.map((row) => Math.max(row.difference, row.differenceHigh ?? 0)));
  if (lowest === highest) { lowest = -1; highest = 1; }
  const reach = highest - lowest, at = (value: number): number => from + (value - lowest) / reach * (to - from);
  const bottom = height - 26 * scale, marks: SVGElement[] = [];
  const zero = at(0);
  marks.push(
    text(narrow ? 0 : label, 15 * scale, narrow ? "Occurrences, difference from expected" : "Occurrences above or below those expected", "start", "say"),
    svg("text", { class: "key-axis b", x: zero - 9 * scale, y: 40 * scale, "text-anchor": "end" }, "Fewer"),
    svg("text", { class: "key-axis a", x: zero + 9 * scale, y: 40 * scale, "text-anchor": "start" }, "More"));
  const step = [1, 2, 5].flatMap((n) => Array.from({ length: 8 }, (_, power) => n * 10 ** power)).sort((x, y) => x - y)
    .find((value) => value / reach * (to - from) > 74 * scale) ?? reach;
  for (let value = Math.ceil(lowest / step) * step; value <= highest; value += step) {
    if (Math.abs(value) < step / 2) continue;
    marks.push(line(at(value), top - 8 * scale, at(value), bottom, "key-grid"), svg("text", { class: "key-axis", x: at(value), y: height - 6 * scale, "text-anchor": "middle" }, signed(value)));
  }
  // The scale of the ratio.
  const left = width - second, logs = rows.flatMap(({ ratio, low, high }) =>
    [ratio, low, high].filter((value): value is number => value !== null && Number.isFinite(value) && value > 0).map(Math.log2));
  const l0 = Math.min(-1, ...logs) - 0.15, l1 = Math.max(1, ...logs) + 0.15;
  const across = (value: number): number => left + (Math.log2(value) - l0) / (l1 - l0) * (width - left - 4);
  if (!narrow) {
    marks.push(text(left, 15 * scale, "Ratio of rates (first / second)", "start", "say"));
    let last = -99;
    for (const value of [1 / 100, 1 / 10, 1 / 5, 1 / 2, 1, 2, 5, 10, 100]) {
      const log = Math.log2(value);
      if (log < l0 || log > l1 || across(value) - last < 24 * scale && value !== 1) continue;
      last = across(value);
      marks.push(line(last, top - 8 * scale, last, bottom, value === 1 ? "key-zero" : "key-grid"),
        svg("text", { class: "key-axis", x: last, y: height - 6 * scale, "text-anchor": last > width - 24 * scale ? "end" : last < left + 12 * scale ? "start" : "middle" }, String(value)));
    }
  }
  const drawn = new Map<string, SVGElement>();
  rows.forEach((row, index) => {
    const y = top + index * deep, middle = y + deep * (narrow ? 0.68 : 0.5), side = sideOf(row), thick = (narrow ? 13 : 16) * scale;
    const x0 = Math.min(zero, at(row.difference)), wide = Math.abs(at(row.difference) - zero);
    const ends = [at(row.difference), row.differenceLow === null ? zero : at(row.differenceLow), row.differenceHigh === null ? zero : at(row.differenceHigh)];
    const beyond = side === "a" ? Math.max(...ends, zero) + 8 * scale : Math.min(...ends, zero) - 8 * scale;
    const name = partOfSpeech(row.upos);
    const group = svg("g", { class: `part-row${!result.testAvailable || row.isKey ? "" : " is-pale"}`, "data-part": row.upos, role:"option", "aria-selected":"false" },
      svg("rect", { class: "part-back", x: 0, y: y + 1, width, height: deep - 2, rx: 4 }),
      svg("text", { class: "corpus-word part-name", x: 8 * scale, y: narrow ? y + 17 * scale : middle + 5.5 * scale }, name),
      row.difference === 0 ? null : svg("rect", { class: `part-bar ${side}`, "data-bar": row.upos, x: x0, y: middle - thick / 2, width: wide, height: thick }),
      row.differenceLow === null ? null : line(at(row.differenceLow), middle, at(row.differenceHigh!), middle, "part-interval"),
      svg("text", { class: "key-axis part-count", x: beyond, y: middle + 4.5 * scale, "text-anchor": side === "a" ? "start" : "end" }, signed(row.difference)),
      narrow ? svg("text", { class: `key-axis${row.isKey ? ` ${side}` : ""}`, x: width - 4, y: y + 17 * scale, "text-anchor": "end" },
        row.ratio === null ? "No ratio" : `Ratio: ${digits(row.ratio)}`) : null,
      ...(narrow || row.ratio === null ? [] : [
        row.low === null ? null : line(across(row.low), middle, across(row.high!), middle, `key-interval ${side}`),
        svg("circle", { class: `part-estimate ${row.difference === 0 ? "neutral" : side}`, cx: across(row.ratio), cy: middle, r: 4.6 * scale })]),
      svg("title", {}, `${name}: ${whole(row.a)} occurrences in ${names[0]}, ${whole(row.b)} in ${names[1]}, ${whole(row.expected)} expected; ratio of first to second: ${row.ratio === null ? "not available" : digits(row.ratio)}; ratio interval: ${row.low === null ? "not available. "+(row.comparisonUnavailable??"") : digits(row.low)+" to "+digits(row.high!)}`));
    drawn.set(row.upos, group); marks.push(group);
  });
  marks.push(line(zero, top - 8 * scale, zero, bottom, "key-zero"));
  const element = svg("svg", { class: "key-plot corpus-plot parts-plot", viewBox: `0 0 ${width} ${height}`, role: "listbox", tabindex: 0,
    "aria-label": "Parts of speech by their difference from the occurrences expected" }, ...marks);
  return { element, rows: drawn, width, height, marks };
}

export interface TextPoint { id: number; title: string; x: number; y: number; tokens: number; occurrences: number; side: Side }
/** Every text by its words and its occurrences. On logarithmic scales the two rates are parallel, and their distance is the ratio. */
export function textsOfPart(part: KeynessPartResult, row: KeynessPartsRow, result: KeynessPartsResult,
  names: readonly [string, string], width: number, scale: number): { marks: SVGElement[]; points: TextPoint[]; height: number } {
  const height = Math.min(470, width * 0.98) + 38 * scale, left = 52 * scale, right = width - 12, top = 58 * scale, floor = height - 46 * scale;
  const all = (["a", "b"] as const).flatMap((side) => part[side].filter(({ tokens }) => tokens > 0).map((each) => ({ ...each, side })));
  const some = all.filter(({ occurrences }) => occurrences > 0), none = all.length - some.length;
  const xs = all.map(({ tokens }) => Math.max(1, tokens)), ys = some.map(({ occurrences }) => occurrences);
  const range = (values: number[]): [number, number] => [Math.min(...values) / 1.25, Math.max(...values) * 1.25];
  const [x0, x1] = range(xs), [y0, y1] = ys.length ? range(ys) : [1, 10], base = none ? floor - 30 * scale : floor;
  const x = (value: number): number => left + Math.log(value / x0) / Math.log(x1 / x0) * (right - left);
  const y = (value: number): number => base - Math.log(value / y0) / Math.log(y1 / y0) * (base - top);
  const marks: SVGElement[] = [];
  const round = decadeTicks(x0, x1, x1 / x0 < 60);
  const ticksX = round.length > 2 ? round : evenTicks(x1, 5).filter((tick) => tick >= x0), ticksY = decadeTicks(y0, y1, y1 / y0 < 60);
  for (const tick of ticksY) marks.push(line(left, y(tick), right, y(tick), "key-grid"), svg("text", { class: "key-axis", x: left - 8 * scale, y: y(tick) + 4.5, "text-anchor": "end" }, whole(tick)));
  let last = -99;
  for (const tick of ticksX) { marks.push(line(x(tick), top, x(tick), floor, "key-grid")); if (x(tick) - last > 44 * scale) { last = x(tick); marks.push(svg("text", { class: "key-axis", x: last, y: floor + 19 * scale, "text-anchor": "middle" }, whole(tick))); } }
  marks.push(svg("text", { class: "key-axis", x: 0, y: 14 * scale }, "Occurrences"), svg("text", { class: "key-axis", x: right, y: height - 6 * scale, "text-anchor": "end" }, "Annotated parts in the text"));
  if (none) marks.push(svg("text", { class: "key-axis", x: left - 8 * scale, y: floor - 6 * scale, "text-anchor": "end" }, "none"));
  const points: TextPoint[] = [];
  for (const side of ["b", "a"] as const) marks.push(svg("g", { class: `search-dots ${side}` }, ...all.filter((each) => each.side === side).map((each) => {
    const point = { ...each, x: x(Math.max(1, each.tokens)), y: each.occurrences ? y(each.occurrences) : floor - 11 * scale };
    points.push(point); return textMark(point.x, point.y, scale);
  })));
  const ends = [["a", row.a / result.a.tokens, names[0]], ["b", row.b / result.b.tokens, names[1]]] as const;
  for (const [side, rate] of ends) {
    if (rate <= 0) continue;
    // The part of the line inside the frame.
    const start = Math.max(x0, y0 / rate), end = Math.min(x1, y1 / rate);
    if (end > start) marks.push(line(x(start), y(start * rate), x(end), y(end * rate), `part-rate ${side}`));
  }
  marks.push(svg("text", { class: "key-axis a", x: left + 4, y: top - 9 * scale }, shorten(names[0], 24)),
    svg("text", { class: "key-axis b", x: right, y: top - 9 * scale, "text-anchor": "end" }, shorten(names[1], 24)));
  return { marks, points, height };
}
