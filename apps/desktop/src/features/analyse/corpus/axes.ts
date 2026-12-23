/** Scales, ticks and axes of the figures. */
import { whole } from "./format.ts";
import { svg } from "./markup.ts";

export type Scale = (value: number) => number;

const linear = (from: number, to: number, start: number, end: number): Scale =>
  (value) => start + (value - from) / (to - from || 1) * (end - start);
const logarithmic = (from: number, to: number, start: number, end: number): Scale =>
  (value) => start + Math.log(value / from) / (Math.log(to / from) || 1) * (end - start);

export interface Axis {
  logarithmic?: boolean;
  minimum: number;
  maximum: number;
  ticks: number[];
  name: string;
  show?: (value: number) => string;
}

export interface Frame {
  x: Scale;
  y: Scale;
  width: number;
  height: number;
  scale: number;
  left: number;
  right: number;
  top: number;
  floor: number;
  marks: SVGElement[];
}

/** Round ticks from zero, about as many as wanted. */
export function evenTicks(maximum: number, wanted: number): number[] {
  if (!(maximum > 0)) return [0];
  const raw = maximum / wanted;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw) ?? raw;
  return Array.from({ length: Math.floor(maximum / step + 1e-9) + 1 }, (_, index) => index * step);
}

/** Powers of ten between two values, with 2 and 5 when there is room for them. */
export function decadeTicks(minimum: number, maximum: number, dense = false): number[] {
  const ticks: number[] = [];
  for (let power = Math.floor(Math.log10(minimum)); power <= Math.log10(maximum) + 1e-9; power += 1) {
    for (const factor of dense ? [1, 2, 5] : [1]) {
      const value = factor * 10 ** power;
      if (value >= minimum * 0.999 && value <= maximum * 1.001) ticks.push(value);
    }
  }
  return ticks.length > 0 ? ticks : [...new Set([minimum, maximum])];
}

/** Text of a figure, in one of its roles. */
export function text(x: number, y: number, content: string, anchor = "start", role = ""): SVGTextElement {
  return svg("text", { class: role ? `corpus-${role}` : null, x, y, "text-anchor": anchor }, content);
}

/** Draw the axes. The name of the vertical axis runs across the top, where it can be read. */
export function drawFrame(width: number, scale: number, x: Axis, y: Axis, gutter = 58): Frame {
  const height = 320 * scale;
  const left = gutter * scale;
  const right = width - 18;
  const top = 34 * scale;
  const floor = height - 48 * scale;
  const atX = (x.logarithmic ? logarithmic : linear)(x.minimum, x.maximum, left, right);
  const atY = (y.logarithmic ? logarithmic : linear)(y.minimum, y.maximum, floor, top);
  const showX = x.show ?? whole;
  const showY = y.show ?? whole;
  const marks: SVGElement[] = y.ticks.flatMap((value) => [
    svg("line", { class: "corpus-gridline", x1: left, x2: right, y1: atY(value), y2: atY(value) }),
    text(left - 9, atY(value) + 4, showY(value), "end"),
  ]);
  let written = -99;
  for (const value of x.ticks) {
    const label = showX(value);
    const half = label.length * 3.7 * scale;
    if (atX(value) - half < written + 8) continue;
    written = atX(value) + half;
    marks.push(
      svg("line", { class: "corpus-axis", x1: atX(value), x2: atX(value), y1: floor, y2: floor + 5 }),
      text(atX(value), floor + 20 * scale, label, "middle"),
    );
  }
  marks.push(
    svg("line", { class: "corpus-axis", x1: left, x2: right, y1: floor, y2: floor }),
    text(left, 14 * scale, y.name),
    text(right, height - 6, x.name, "end"),
  );
  return { x: atX, y: atY, width, height, scale, left, right, top, floor, marks };
}

export function path(points: Array<[number, number]>, role: string, closed = false): SVGPathElement {
  const commands = points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
  return svg("path", { class: `corpus-${role}`, d: closed ? `${commands}Z` : commands });
}

export const dot = (x: number, y: number, radius: number): SVGCircleElement =>
  svg("circle", { class: "corpus-dot", cx: x, cy: y, r: radius });
