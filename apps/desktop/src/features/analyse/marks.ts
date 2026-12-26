/**
 * The points of the figures.
 *
 * A point looks different only when it stands for a different kind of thing. A word is a small flat dot, strong or
 * pale. A text is a soft dot of one size, spread within its row. The chosen one has a ring and a larger name, and keeps
 * its colour. Overlap also makes a point darker, so the strength of a point never carries a variable.
 */
import { spread } from "./corpus/format";
import { svg } from "./corpus/markup";

export const WORD_RADIUS = { strong: 3.2, pale: 2.2 } as const;

export interface Dot {
  x: number;
  radius: number;
  /** Dots without room are spread by it, always in the same way. */
  name: string;
}

const TEXT_RADIUS = 3.4;
/** How much of the distance between two dots is kept. */
const WORD_DISTANCES = [1, 0.75, 0.5];

export const wordMark = (x: number, y: number, pale: boolean, radius: number, role = ""): SVGCircleElement =>
  svg("circle", { class: `mark-word${pale ? " is-pale" : ""}${role ? ` ${role}` : ""}`, cx: x, cy: y, r: radius });

/** A text. Its place across can be a share of the width. */
export const textMark = (x: number | string, y: number, scale = 1): SVGCircleElement =>
  svg("circle", { class: "mark-text", cx: x, cy: y, r: TEXT_RADIUS * scale });

/**
 * The distance of a text from its value and from the middle of its row, always the same for the same text. Texts with
 * the same whole number are spread around it, without reaching the middle between two numbers.
 */
export const textPlace = (name: string, step: number, row: number, scale = 1): { across: number; down: number } => ({
  across: (spread(`${name} across`) - 0.5) * Math.min(step * 0.7, 16 * scale),
  down: (spread(name) - 0.5) * row * 0.6,
});

/** The ring and the name of the chosen point. The name stays on the side where it was written, if there is room. */
export function chosenMark(
  x: number, y: number, name: string, radius: number, width: number, wide: number, left = false,
): SVGElement[] {
  const beside = radius + 9;
  const before = left ? x - beside - wide >= 0 : x + beside + wide > width;
  return [
    svg("circle", { class: "mark-ring", cx: x, cy: y, r: Math.max(7, radius + 4) }),
    svg("text", { class: "mark-name", x: x + (before ? -beside : beside), y: y + 7, "text-anchor": before ? "end" : "start" }, name),
  ];
}

/** The places of the dots of one row beside each other, or null when they do not fit. */
function placed(dots: readonly Dot[], room: number, apart: number): number[] | null {
  const offsets = new Array<number>(dots.length).fill(0);
  const order = dots.map((_, index) => index).sort((one, other) => dots[one].x - dots[other].x || dots[other].radius - dots[one].radius);
  const widest = Math.max(0, ...dots.map(({ radius }) => radius));
  let near: number[] = [];
  for (const index of order) {
    const { x, radius: own } = dots[index];
    near = near.filter((other) => x - dots[other].x < own + widest);
    const closed = near.flatMap((other): Array<[number, number]> => {
      const reach = (own + dots[other].radius) * apart;
      const left = reach ** 2 - (x - dots[other].x) ** 2;
      return left <= 0 ? [] : [[offsets[other] - Math.sqrt(left), offsets[other] + Math.sqrt(left)]];
    });
    const free = [0, ...closed.flat()]
      .filter((offset) => Math.abs(offset) <= room - own && !closed.some(([from, to]) => offset > from + 1e-6 && offset < to - 1e-6))
      .sort((one, other) => Math.abs(one) - Math.abs(other));
    if (free.length === 0) return null;
    offsets[index] = free[0];
    near.push(index);
  }
  return offsets;
}

/** The distance of each word from the middle of one row. */
export function wordsBeside(dots: readonly Dot[], room: number): number[] {
  for (const apart of WORD_DISTANCES) {
    const places = placed(dots, room, apart);
    if (places !== null) return places;
  }
  return dots.map(({ name, radius }) => (spread(name) - 0.5) * 2 * Math.max(0, room - radius));
}
