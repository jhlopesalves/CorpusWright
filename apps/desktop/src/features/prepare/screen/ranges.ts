import type { PreparationLineRange as Range } from "../../../generated/PreparationLineRange";
import type { PreparationExclusions } from "../../../generated/PreparationExclusions";
import type { PassagePlace } from "../../../generated/PassagePlace";

export type Item = { places: PassagePlace[] };
export type Decisions = Map<string, Range[]>;

export function coverage(item: Item, paths: string[], saved: Decisions) {
  const texts = new Map<number, boolean>();
  let count = 0;
  for (const { text, start, end } of item.places) {
    const covered = saved.get(paths[text])?.some(range => range.start <= start && range.end >= end) ?? false;
    if (covered) count++;
    texts.set(text, (texts.get(text) ?? true) && covered);
  }
  return { all: count > 0 && count === item.places.length, some: count > 0, texts: [...texts.values()].filter(Boolean).length };
}

function merge(ranges: Range[]) {
  const merged: Range[] = [];
  for (const { start, end } of ranges.sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

function subtract(saved: Range[], cuts: Range[]) {
  const result: Range[] = [];
  let i = 0;
  for (const { start, end } of saved) {
    let cursor = start;
    while (i < cuts.length && cuts[i].end < cursor) i++;
    while (i < cuts.length && cuts[i].start <= end) {
      if (cuts[i].start > cursor) result.push({ start: cursor, end: cuts[i].start - 1 });
      cursor = cuts[i].end + 1;
      if (cursor > end) break;
      i++;
    }
    if (cursor <= end) result.push({ start: cursor, end });
  }
  return result;
}

/** Whole replacements for touched texts only. The project stores the union of
 * ranges, so protect other fully covered items in the current scan on retain. */
export function replacements(
  paths: string[], saved: Decisions, items: Item[], chosen: Set<Item>, exclude: boolean,
): PreparationExclusions[] {
  const edits: Decisions = new Map();
  for (const item of chosen) {
    for (const { text, start, end } of item.places) {
      const path = paths[text];
      if (!edits.has(path)) edits.set(path, []);
      edits.get(path)!.push({ start, end });
    }
  }
  const protect: Decisions = new Map();
  if (!exclude) {
    for (const item of items) {
      if (chosen.has(item) || !coverage(item, paths, saved).all) continue;
      for (const place of item.places) {
        const path = paths[place.text];
        if (!edits.has(path)) continue;
        if (!protect.has(path)) protect.set(path, []);
        protect.get(path)!.push(place);
      }
    }
  }
  return Array.from(edits, ([sourcePath, changes]) => {
    const previous = saved.get(sourcePath) ?? [];
    const ranges = exclude ? merge([...previous, ...changes])
      : merge([...subtract(previous, merge(changes)), ...protect.get(sourcePath) ?? []]);
    return { sourcePath, ranges };
  });
}
