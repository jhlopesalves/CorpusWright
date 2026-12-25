/**
 * The points of the figures.
 *
 * A point looks different only when it stands for a different kind of thing. A word is a small flat dot, strong or
 * pale. A text is a larger flat dot, with its area in proportion to the tokens. The chosen one has a ring and a larger
 * name, and keeps its colour. Overlap also makes a point darker, so the strength of a point never carries a variable.
 */
import { spread } from "./corpus/format";
import { svg } from "./corpus/markup";

export const WORD_RADIUS = { strong: 2.6, pale: 1.8 } as const;

export interface Dot {
  x: number;
  radius: number;
  /** Dots without room are spread by it, always in the same way. */
  name: string;
}

export interface Arrangement {
  /** What the radius of every dot is multiplied by. */
  shrink: number;
  /** For each row, the distance of each dot from the middle of the row. */
  offsets: number[][];
}

/** How small the dots can become, one size for all the rows. */
const TEXT_SIZES = [1, 0.87, 0.77, 0.68, 0.6];
/** How much of the distance between two dots is kept, first in every row and then only in the full ones. */
const TEXT_DISTANCES = [0.92, 0.75, 0.55, 0.35, 0.2, 0.1];
const WORD_DISTANCES = [1, 0.75, 0.5];

export const wordMark = (x: number, y: number, pale: boolean, radius: number, role = ""): SVGCircleElement =>
  svg("circle", { class: `mark-word${pale ? " is-pale" : ""}${role ? ` ${role}` : ""}`, cx: x, cy: y, r: radius });

export const textMark = (x: number, y: number, radius: number): SVGCircleElement =>
  svg("circle", { class: "mark-text", cx: x, cy: y, r: radius });

/** The area is in proportion to the tokens, between the smallest dot that can be seen and the largest that fits. */
export const textRadius = (tokens: number): number => Math.max(2.6, Math.min(11, Math.sqrt(tokens) / 13));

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
function placed(dots: readonly Dot[], room: number, shrink: number, apart: number): number[] | null {
  const offsets = new Array<number>(dots.length).fill(0);
  const order = dots.map((_, index) => index).sort((one, other) => dots[one].x - dots[other].x || dots[other].radius - dots[one].radius);
  const widest = Math.max(0, ...dots.map(({ radius }) => radius)) * shrink;
  let near: number[] = [];
  for (const index of order) {
    const { x, radius } = dots[index];
    const own = radius * shrink;
    near = near.filter((other) => x - dots[other].x < own + widest);
    const closed = near.flatMap((other): Array<[number, number]> => {
      const reach = (own + dots[other].radius * shrink) * apart;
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

function arrange(rows: ReadonlyArray<readonly Dot[]>, room: number, sizes: readonly number[], distances: readonly number[]): Arrangement {
  for (const shrink of sizes) {
    const offsets = rows.map((row) => placed(row, room, shrink, distances[0]));
    if (offsets.every((places) => places !== null)) return { shrink, offsets: offsets as number[][] };
  }
  const shrink = sizes[sizes.length - 1];
  return {
    shrink,
    offsets: rows.map((row) => {
      for (const apart of distances) {
        const places = placed(row, room, shrink, apart);
        if (places !== null) return places;
      }
      return row.map(({ name, radius }) => (spread(name) - 0.5) * 2 * Math.max(0, room - radius * shrink));
    }),
  };
}

/** Texts beside each other, so that they can be counted. A full row does not change the places of the others. */
export const textsBeside = (rows: ReadonlyArray<readonly Dot[]>, room: number): Arrangement =>
  arrange(rows, room, TEXT_SIZES, TEXT_DISTANCES);

/** Words beside each other in one row, all of their own size. */
export const wordsBeside = (dots: readonly Dot[], room: number): number[] => arrange([dots], room, [1], WORD_DISTANCES).offsets[0];
