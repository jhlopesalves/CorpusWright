/** The text of a line: its two contexts cut and marked, and the occurrences of a query in a longer text. */
import type { ConcordanceRow } from "../ipc";
import { html } from "../corpus/markup";
import { labelNodes, withoutLabelMarks, withoutLabelWords } from "../../../shared/speaker-labels";
import { typeKey } from "../type-key";
import type { LineFilter, LineKey } from "./asks";

/** Line breaks and runs of spaces read as one space. */
export const tidy = (text: string): string => text.replace(/\s+/g, " ");

const same = (caseSensitive: boolean) => (word: string): string => typeKey(word, caseSensitive);

/** The three keys order the lines, each with its own colour. `filter` is the word that the lines were chosen by. */
export type PieceRole = "plain" | "key-1" | "key-2" | "key-3" | "filter";
const KEY_ROLES = ["key-1", "key-2", "key-3"] as const;
export interface Piece {
  role: PieceRole;
  text: string;
}

export interface LineStyle {
  keys: readonly LineKey[];
  filter: LineFilter | null;
  caseSensitive: boolean;
  /** Words shown on each side, or 0 for all that fit. */
  words: number;
  /** Additional forms supplied by the core for a lemma neighbour. */
  markedTokens?: readonly string[];
}

/**
 * One context of a line, in reading order. The words are found in the text one by one, from the
 * query outwards, so that what stands between them keeps its place.
 */
export function contextPieces(side: "left" | "right", row: ConcordanceRow, style: LineStyle): Piece[] {
  const { keys, filter, words } = style;
  const left = side === "left";
  const fold = same(style.caseSensitive);
  const tokens = left ? [...row.leftContext].reverse() : row.rightContext;
  let rest = tidy((left ? row.leftText : row.rightText)
    ?? (left ? `${row.leftContext.join(" ")} ` : ` ${row.rightContext.join(" ")}`));
  let unlabelled = withoutLabelWords(rest);
  const filtered = filter && (filter.side === "both" || filter.side === side) ? filter : null;
  const marked = new Set(filtered ? [filtered.word, ...(style.markedTokens ?? [])].map(fold) : []);
  const reach = Math.max(3, filtered?.window ?? 0, words);
  const pieces: Piece[] = [];
  const add = (role: PieceRole, text: string): void => {
    if (text !== "") pieces.push({ role, text });
  };
  for (const [index, token] of tokens.slice(0, words === 0 ? reach : words).entries()) {
    const at = left ? unlabelled.lastIndexOf(token) : unlabelled.indexOf(token);
    if (at < 0) break;
    const key = keys.indexOf(`${side}${index + 1}` as LineKey);
    const role = filtered && index < filtered.window && marked.has(fold(token)) ? "filter"
      : KEY_ROLES[key] ?? "plain";
    const beyond = left ? rest.slice(at + token.length) : rest.slice(0, at);
    add("plain", beyond);
    add(role, token);
    rest = left ? rest.slice(0, at) : rest.slice(at + token.length);
    unlabelled = left ? unlabelled.slice(0, at) : unlabelled.slice(at + token.length);
  }
  if (words === 0 || tokens.length < words) add("plain", rest);
  return left ? pieces.reverse() : pieces;
}

/** The words found in a line. Two speakers can share them, and then a label stands between. */
export const nodeText = (row: Pick<ConcordanceRow, "node" | "nodeText">): string => withoutLabelMarks(tidy(row.nodeText ?? row.node));

/** The words found, to put in the page. */
export const nodeParts = (row: Pick<ConcordanceRow, "node" | "nodeText">): (string | HTMLElement)[] =>
  labelNodes(tidy(row.nodeText ?? row.node));

/** One context of a line, to put in the page. */
export const contextParts = (side: "left" | "right", row: ConcordanceRow, style: LineStyle): (string | HTMLElement)[] =>
  contextPieces(side, row, style).flatMap(({ role, text }) =>
    role === "plain" ? labelNodes(text) : [html("em", { class: `is-${role}` }, text)]);

/** The word of a line that a key orders by, as the core compares it. */
export function wordAt(row: ConcordanceRow, key: LineKey, caseSensitive: boolean): string {
  const fold = same(caseSensitive);
  if (key === "node") return fold(nodeText(row));
  const distance = Number(key.at(-1));
  return fold((key.startsWith("left") ? row.leftContext.at(-distance) : row.rightContext[distance - 1]) ?? "");
}

export interface TextPart {
  marked: boolean;
  text: string;
}

/** A text cut where the words of the query stand one after the other. */
export function markOccurrences(
  text: string,
  tokens: readonly string[],
  query: readonly string[],
  caseSensitive: boolean,
): TextPart[] {
  const fold = same(caseSensitive);
  const wanted = query.map(fold);
  const places: Array<[start: number, end: number]> = [];
  const words = withoutLabelWords(text);
  let from = 0;
  for (const token of tokens) {
    const at = words.indexOf(token, from);
    if (at < 0) break;
    places.push([at, at + token.length]);
    from = at + token.length;
  }
  const parts: TextPart[] = [];
  let written = 0;
  for (let index = 0; index + wanted.length <= places.length;) {
    if (wanted.length === 0 || wanted.some((word, next) => fold(tokens[index + next]) !== word)) {
      index += 1;
      continue;
    }
    const [start] = places[index];
    const [, end] = places[index + wanted.length - 1];
    if (start > written) parts.push({ marked: false, text: text.slice(written, start) });
    parts.push({ marked: true, text: text.slice(start, end) });
    written = end;
    index += wanted.length;
  }
  if (written < text.length) parts.push({ marked: false, text: text.slice(written) });
  return parts;
}

/** The three shared columns of a concordance line. */
export function lineColumns(row: ConcordanceRow, style: LineStyle): HTMLElement[] {
  const side = (name: "left" | "right"): HTMLElement => html("span", { class: `is-${name}` },
    html("span", {}, ...contextParts(name, row, style)));
  return [side("left"), html("span", { class: "is-node" }, ...nodeParts(row)), side("right")];
}
