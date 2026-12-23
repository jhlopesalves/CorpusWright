/** Numbers as the Corpus screen writes them. */

export const whole = (value: number): string => Math.round(value).toLocaleString("en-GB");

export const percent = (share: number, digits = 1): string => `${(share * 100).toFixed(digits)}%`;

export const counted = (value: number, one: string, many: string): string =>
  `${whole(value)} ${value === 1 ? one : many}`;

export const texts = (value: number): string => counted(value, "text", "texts");

/** The name of a file without its folders. */
export const fileName = (path: string): string => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

/** A stable number between 0 and 1 for a string. It spreads marks that would otherwise coincide. */
export function spread(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return ((hash >>> 0) % 9973) / 9973;
}
