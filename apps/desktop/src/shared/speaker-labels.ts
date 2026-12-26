/** Speaker labels that are not counted come from the core between two marks, which are
 * noncharacters of Unicode. They are shown in grey and never leave the application. */
const LABEL = /\uFDD0([^\uFDD0\uFDD1]*)\uFDD1/g;
const MARKS = /[\uFDD0\uFDD1]/g;

export const withoutLabelMarks = (text: string) => text.replace(MARKS, "");

/** The same text for a search of its words: nothing is found inside a label. */
export const withoutLabelWords = (text: string) => text.includes("\uFDD0")
  ? text.replace(LABEL, label => "\uFDD0".repeat(label.length)) : text;

/** The pieces of a text. A context can begin or end inside a label, which then has one mark. */
export function labelPieces(text: string): { text: string; label: boolean }[] {
  const start = text.indexOf("\uFDD0");
  const end = text.indexOf("\uFDD1");
  if (start < 0 && end < 0) return [{ text, label: false }];
  let whole = text;
  if (end >= 0 && (start < 0 || end < start)) whole = `\uFDD0${whole}`;
  if (whole.lastIndexOf("\uFDD0") > whole.lastIndexOf("\uFDD1")) whole += "\uFDD1";
  const pieces: { text: string; label: boolean }[] = [];
  let done = 0;
  for (const match of whole.matchAll(LABEL)) {
    if (match.index > done) pieces.push({ text: whole.slice(done, match.index), label: false });
    if (match[1]) pieces.push({ text: match[1], label: true });
    done = match.index + match[0].length;
  }
  if (done < whole.length) pieces.push({ text: whole.slice(done), label: false });
  return pieces;
}

/** A text to put in the page, with each label in its own element. */
export function labelNodes(text: string): (string | HTMLElement)[] {
  return labelPieces(text).map((piece) => {
    if (!piece.label) return piece.text;
    const label = document.createElement("span");
    label.className = "speaker-label";
    label.textContent = piece.text;
    return label;
  });
}

/** "Mildred, Paul, Speaker 2 and Speaker 1", and after four names "and 12 more". */
export function labelNames(names: readonly string[]): string {
  const listed = names.length > 5
    ? [...names.slice(0, 4), `${(names.length - 4).toLocaleString("en-GB")} more`] : [...names];
  return listed.length < 2 ? listed.join("") : `${listed.slice(0, -1).join(", ")} and ${listed[listed.length - 1]}`;
}
