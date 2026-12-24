/**
 * Two small corpora made by rule, so that their counts are known before any analysis: eight texts in two
 * subcorpora, and twelve, which are those eight with four more. A curve is fitted from ten texts on.
 *
 * Every tenth word is "the". Every sixth word of ten is "dear" in the letters, "council" in the longest
 * report and "report" in the others. Each text has one numeral and two words found nowhere else. The
 * remaining words go round a list of 16 in the letters and of 40 in the reports.
 */
const COMMON = [
  "garden", "path", "gate", "river", "stone", "bridge", "field", "house",
  "winter", "summer", "morning", "evening", "letter", "window", "table", "road",
  "market", "village", "church", "school", "farm", "wall", "hill", "wood",
  "meeting", "member", "clerk", "minute", "motion", "vote", "budget", "repair",
  "lamp", "drain", "tenant", "rent", "notice", "survey", "contract", "record",
];

const ONCE = [
  "almanac", "bramble", "cistern", "dovecote", "ember", "furlong", "gosling", "hassock",
  "icehouse", "juniper", "kestrel", "lantern", "milestone", "nettle", "orchard", "parapet",
  "quarry", "rookery", "sundial", "thicket", "upland", "viaduct", "weir", "yeoman",
];

const TEXTS: Array<[path: string, tokens: number]> = [
  ["Letters/first.txt", 100],
  ["Letters/second.txt", 120],
  ["Letters/third.txt", 140],
  ["Letters/fourth.txt", 160],
  ["Reports/drains.txt", 200],
  ["Reports/lamps.txt", 240],
  ["Reports/roads.txt", 400],
  ["Reports/year.txt", 640],
];

const MORE_TEXTS: typeof TEXTS = [
  ["Letters/fifth.txt", 180],
  ["Letters/sixth.txt", 220],
  ["Reports/bridges.txt", 300],
  ["Reports/rents.txt", 340],
];

export interface KnownText {
  path: string;
  words: string[];
}

const written = ([path, tokens]: (typeof TEXTS)[number], text: number): KnownText => {
  const letter = path.startsWith("Letters/");
  const words = Array.from({ length: tokens }, (_, position) => {
    if (position % 10 === 0) return "the";
    if (position % 10 === 5) return letter ? "dear" : tokens === 640 ? "council" : "report";
    return COMMON[position * 3 % (letter ? 16 : 40)]!;
  });
  words[3] = String(1950 + text);
  words[7] = ONCE[text * 2]!;
  words[17] = ONCE[text * 2 + 1]!;
  return { path, words };
};

export const knownTexts: KnownText[] = TEXTS.map(written);
export const twelveTexts: KnownText[] = [...TEXTS, ...MORE_TEXTS].map(written);

/** The texts in the order of their paths, in which the known answers number them. */
export const numbered = (texts: KnownText[]): KnownText[] => [...texts].sort((left, right) => left.path < right.path ? -1 : 1);
