/** The rate of the query in each text, by subcorpus. */
import { evenTicks, text } from "../corpus/axes";
import type { Drawing, FigurePoint } from "../corpus/figures";
import { rate, spread, texts, whole } from "../corpus/format";
import { svg } from "../corpus/markup";
import { rateName, type RateBase } from "../words/names";

export interface TextRate {
  id: number;
  title: string;
  subcorpus: string;
  occurrences: number;
  tokens: number;
  /** Occurrences for each token of the text. */
  rate: number;
  /** Share of all the occurrences. */
  share: number;
}

export interface TextGroup {
  /** The name of the subcorpus, or an empty string for a corpus without them. */
  name: string;
  /** The selected texts with the query. */
  rates: readonly TextRate[];
  /** All the selected texts. */
  texts: number;
}

export interface DispersionDrawing extends Drawing {
  /** The text of each point. */
  ids: number[];
}

/** The median rate of all the texts of a group, those without the query included. */
export function medianRate({ rates, texts: all }: TextGroup): number {
  const sorted = rates.map((each) => each.rate).sort((one, other) => one - other);
  const absent = all - sorted.length;
  const at = (place: number): number => place < absent ? 0 : sorted[place - absent];
  return all === 0 ? 0 : (at(Math.floor((all - 1) / 2)) + at(Math.ceil((all - 1) / 2))) / 2;
}

export function drawDispersion(
  groups: readonly TextGroup[],
  per: RateBase,
  { width, scale }: { width: number; scale: number },
): DispersionDrawing {
  const unit = Number(per);
  const small = width < 620 * scale;
  const named = groups.some(({ name }) => name !== "");
  const left = (named ? small ? 104 : 190 : small ? 92 : 130) * scale;
  const right = width - 26 * scale;
  const row = 74 * scale;
  const top = 26 * scale;
  const height = groups.length * row + top + 8;
  const most = Math.max(...groups.flatMap(({ rates }) => rates.map((each) => each.rate * unit)), 0) * 1.04 || 1;
  const at = (value: number): number => left + value / most * (right - left);
  const marks: SVGElement[] = evenTicks(most, small ? 4 : 9).flatMap((value) => [
    svg("line", { class: "corpus-gridline", x1: at(value), x2: at(value), y1: top, y2: height }),
    text(at(value), 14 * scale, Number(value.toFixed(3)).toLocaleString("en-GB"), "middle"),
  ]);
  marks.push(text(0, 14 * scale, rateName(per).replace("per", "Per")));
  const points: FigurePoint[] = [];
  const ids: number[] = [];
  groups.forEach((group, place) => {
    const middle = top + (place + 0.5) * row;
    const amount = `${whole(group.rates.length)} of ${texts(group.texts)}`;
    if (named) {
      const name = small && group.name.length > 12 ? `${group.name.slice(0, 11)}…` : group.name;
      marks.push(text(0, middle - 4 * scale, name, "start", "word"), text(0, middle + 16 * scale, amount));
    } else marks.push(text(0, middle + 4 * scale, amount));
    // The largest dots are drawn first, so that none hides a smaller one.
    marks.push(svg("g", { class: "search-dots" }, ...[...group.rates]
      .sort((one, other) => other.tokens - one.tokens)
      .map((each) => {
        const x = at(each.rate * unit);
        const y = middle + (spread(each.title) - 0.5) * row * 0.62;
        points.push({
          x, y, word: each.title,
          lines: [`${whole(each.occurrences)} in ${whole(each.tokens)} tokens, ${rate(each.rate, unit)} ${rateName(per)}`],
        });
        ids.push(each.id);
        return svg("circle", { cx: x, cy: y, r: Math.max(2.6, Math.min(11, Math.sqrt(each.tokens) / 13)) * scale });
      })));
    const median = at(medianRate(group) * unit);
    marks.push(svg("line", {
      class: "corpus-median search-median", x1: median, x2: median, y1: middle - 23 * scale, y2: middle + 23 * scale,
    }));
  });
  return { width, height, marks, points, ids };
}

/** The dot under a position. The smallest of those that cover it is the one on top. */
export function dotAt({ points }: DispersionDrawing, x: number, y: number): number | null {
  let best: number | null = null;
  let least = 12;
  points.forEach((point, index) => {
    const distance = Math.hypot(point.x - x, point.y - y);
    if (distance > least) return;
    least = distance;
    best = index;
  });
  return best;
}
