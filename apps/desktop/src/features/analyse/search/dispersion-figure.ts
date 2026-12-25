/** The occurrences of a word or query in each text, or their rate, by group of texts. */
import { evenTicks, text } from "../corpus/axes";
import type { Drawing, FigurePoint } from "../corpus/figures";
import { rate, texts, whole } from "../corpus/format";
import { svg } from "../corpus/markup";
import { textMark, textRadius, textsBeside } from "../marks";
import { rateName, type RateChoice } from "../words/names";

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
  /** The colour of a group that is compared with another. */
  role?: "a" | "b";
}

export interface DispersionDrawing extends Drawing {
  /** The text of each point. */
  ids: number[];
}

/** The median of all the texts of a group, those without the query included. */
export function medianOf({ rates, texts: all }: TextGroup, value: (text: TextRate) => number): number {
  const sorted = rates.map(value).sort((one, other) => one - other);
  const absent = all - sorted.length;
  const at = (place: number): number => place < absent ? 0 : sorted[place - absent];
  return all === 0 ? 0 : (at(Math.floor((all - 1) / 2)) + at(Math.ceil((all - 1) / 2))) / 2;
}

export function drawDispersion(
  groups: readonly TextGroup[],
  per: RateChoice,
  { width, scale, row = 86 }: { width: number; scale: number; row?: number },
): DispersionDrawing {
  const value = (each: TextRate): number => per === "none" ? each.occurrences : each.rate * Number(per);
  const small = width < 620 * scale;
  const narrow = width < 480 * scale;
  const named = groups.some(({ name }) => name !== "");
  const left = (named ? narrow ? 118 : small ? 160 : 190 : small ? 92 : 130) * scale;
  const letters = narrow ? 12 : small ? 18 : Infinity;
  const right = width - 26 * scale;
  const deep = row * scale;
  const top = 26 * scale;
  const height = groups.length * deep + top + 8;
  const most = Math.max(...groups.flatMap(({ rates }) => rates.map(value)), 0) * 1.04 || 1;
  const at = (amount: number): number => left + amount / most * (right - left);
  const marks: SVGElement[] = evenTicks(most, small ? 4 : 9).filter((tick) => per !== "none" || Number.isInteger(tick)).flatMap((tick) => [
    svg("line", { class: "corpus-gridline", x1: at(tick), x2: at(tick), y1: top, y2: height }),
    text(at(tick), 14 * scale, Number(tick.toFixed(3)).toLocaleString("en-GB"), "middle"),
  ]);
  marks.push(text(0, 14 * scale, per === "none" ? "Occurrences" : rateName(per).replace("per", "Per")));
  const points: FigurePoint[] = [];
  const ids: number[] = [];
  const { shrink, offsets } = textsBeside(groups.map(({ rates }) => rates.map((each) => ({
    x: at(value(each)), radius: textRadius(each.tokens) * scale, name: each.title,
  }))), deep * 0.45);
  groups.forEach((group, place) => {
    const middle = top + (place + 0.5) * deep;
    const amount = `${whole(group.rates.length)} of ${texts(group.texts)}`;
    if (named) {
      const name = group.name.length > letters ? `${group.name.slice(0, letters - 1)}…` : group.name;
      const title = text(0, middle - 4 * scale, name, "start", "word");
      if (group.role) title.classList.add(group.role);
      marks.push(title, text(0, middle + 16 * scale, amount));
    } else marks.push(text(0, middle + 4 * scale, amount));
    // The largest dots are drawn first, so that none hides a smaller one.
    marks.push(svg("g", { class: `search-dots${group.role ? ` ${group.role}` : ""}` }, ...group.rates
      .map((each, index) => ({ each, offset: offsets[place][index] }))
      .sort((one, other) => other.each.tokens - one.each.tokens)
      .map(({ each, offset }) => {
        const x = at(value(each));
        const y = middle + offset;
        points.push({
          x, y, word: each.title,
          lines: [`${whole(each.occurrences)} in ${whole(each.tokens)} tokens${per === "none" ? "" : `, ${rate(each.rate, Number(per))} ${rateName(per)}`}`],
        });
        ids.push(each.id);
        return textMark(x, y, textRadius(each.tokens) * scale * shrink);
      })));
    const median = at(medianOf(group, value));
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
