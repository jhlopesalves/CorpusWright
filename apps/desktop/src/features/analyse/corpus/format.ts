/** Numbers as the Corpus screen writes them. */

export const whole = (value: number): string => Math.round(value).toLocaleString("en-GB");

export const percent = (share: number, digits = 1): string => `${(share * 100).toFixed(digits)}%`;

export const counted = (value: number, one: string, many: string): string =>
  `${whole(value)} ${value === 1 ? one : many}`;

export const texts = (value: number): string => counted(value, "text", "texts");

/** How much of the corpus a build has read. */
export const buildAmount = (
  { filesDone, filesTotal, tokensSeen }: Record<"filesDone" | "filesTotal" | "tokensSeen", number>,
): string => `${whole(filesDone)} of ${counted(filesTotal, "file", "files")}, ${counted(tokensSeen, "token", "tokens")}`;

export const corpusSize = (
  { documentCount, totalTokens, totalTypes }: Record<"documentCount" | "totalTokens" | "totalTypes", number>,
): string =>
  [texts(documentCount), counted(totalTokens, "token", "tokens"), counted(totalTypes, "type", "types")].join(", ");

/** The name of a file without its folders. */
export interface TextAttribution { title: string; credit: string; link: string; licence?: string }
let textAttributions = new Map<string, TextAttribution>();
export function setTextAttributions(items: ReadonlyMap<string, TextAttribution>): void {
  textAttributions = new Map(items);
}
export const hasTextAttributions = (): boolean => textAttributions.size > 0;
export function textAttribution(path: string): TextAttribution | undefined { return textAttributions.get(path); }
export const textTitle = (path: string, fallback = path): string => textAttribution(path)?.title || fallback;
export const fileName = (path: string): string => textAttribution(path)?.title || path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

/** A stable number between 0 and 1 for a string. It spreads marks that would otherwise coincide. */
export function spread(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return ((hash >>> 0) % 9973) / 9973;
}

/** A share as a rate per so many tokens. Large rates need no decimals. */
export function rate(share: number, tokens: number): string {
  const value = share * tokens;
  return value >= 100 ? whole(value) : value.toFixed(value >= 10 ? 1 : 2);
}

/** A number with so many decimals, always written. Below zero it has a minus and not a hyphen, and nought has no sign. */
export function decimal(value: number, digits: number): string {
  const written = Math.abs(value).toLocaleString("en-GB", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return value < 0 && /[1-9]/.test(written) ? `−${written}` : written;
}

/** A share in whole per cent, without calling a part of the whole none or all of it. */
export function roundPercent(share: number): string {
  if (share >= 0.995) return share === 1 ? "100%" : "over 99%";
  return share < 0.005 ? "under 1%" : percent(share, 0);
}

/** Keep a near-equal ratio distinguishable from one without exposing floating-point digits. */
export function nearUnitRatio(value: number): string | null {
  if (value === 1 || value.toFixed(2) !== "1.00") return null;
  const digits = Math.max(4, Math.ceil(-Math.log10(Math.abs(value - 1))));
  return value.toFixed(digits);
}

/** Observed DP with its conditional random mean. */
export const dpPair = (observed: number | null, random: number | null): string =>
  observed === null ? "" : random === null ? observed.toFixed(2) : observed.toFixed(2) + " (" + random.toFixed(2) + ")";
