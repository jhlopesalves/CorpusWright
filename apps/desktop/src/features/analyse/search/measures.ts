/** The measures of association, and how their values are written. */
import type { ConcordanceCollocateRow } from "../ipc";
import { decimal, whole } from "../corpus/format";
import type { CollocateSettings, Measure } from "./asks";

export const MEASURES: ReadonlyArray<readonly [Measure, string]> = [
  ["g2", "G²"], ["logRatio", "Log ratio"], ["mi", "MI"], ["mi3", "MI³"], ["zScore", "z-score"], ["tScore", "t-score"],
];

export const measureName = (measure: Measure): string => MEASURES.find(([id]) => id === measure)![1];

/** The value of a measure. A word that never stands outside the window has no log ratio. */
export function score(row: ConcordanceCollocateRow, measure: Measure, digits = measure === "g2" ? 0 : 2): string {
  const value = row[measure];
  return value === null ? "none" : digits === 0 ? whole(value) : decimal(value, digits);
}

/** Critical value of the chi-squared distribution with one degree of freedom at p < 0.001. */
export const CRITICAL_G2 = 10.83;

export const isSignificant = ({ g2 }: ConcordanceCollocateRow): boolean => (g2 ?? 0) >= CRITICAL_G2;

/** Whether a word is more frequent inside the window than outside it. */
export const isAttracted = ({ o11, o12, o21, o22 }: ConcordanceCollocateRow): boolean =>
  o11 * (o21 + o22) > o21 * (o11 + o12);

export const windowName = ({ span, side }: Pick<CollocateSettings, "span" | "side">): string =>
  `${span === 1 ? "one token" : `${span} tokens`}${side === "both" ? "" : ` on the ${side}`}`;
