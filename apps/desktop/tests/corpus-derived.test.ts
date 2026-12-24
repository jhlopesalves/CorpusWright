/** The numbers that the Corpus screen works out, against values worked out by hand. */
import assert from "node:assert/strict";
import {
  dispersionBars,
  lengthMoments,
  lorenzCurve,
  maximumDispersion,
  maximumEntropy,
  naturalLogarithm,
  predictedTypes,
  textsHoldingHalf,
} from "../src/features/analyse/corpus/derived.ts";
import { evenTicks, decadeTicks } from "../src/features/analyse/corpus/axes.ts";
import { readFileSync } from "node:fs";
import { buildAmount, corpusSize, fileName } from "../src/features/analyse/corpus/format.ts";
import { layOutMap, nearestInDirection, nearestMark, wordAt } from "../src/features/analyse/corpus/map-layout.ts";
import { knownAnswers } from "./known-corpus.ts";
import { knownTexts } from "./known-texts.ts";

const near = (actual: number | null, expected: number): void =>
  assert(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

// Half of 2,000 tokens is 1,000. The longest text has 640, and the two longest have 1,040.
const lengths = knownTexts.map(({ words }) => words.length).sort((a, b) => a - b);
assert.deepEqual(knownAnswers.profile.documentLengths, lengths);
assert.equal(textsHoldingHalf(lengths), 2);
assert.equal(textsHoldingHalf([5]), 1);
assert.equal(textsHoldingHalf([10, 10, 10, 10]), 2, "exactly half is enough");

const curve = lorenzCurve(lengths);
assert.equal(curve.length, 8);
assert.deepEqual(curve[0], { texts: 1 / 8, tokens: 100 / 2000 });
assert.deepEqual(curve[7], { texts: 1, tokens: 1 });

near(predictedTypes({ heapsK: 3, heapsBeta: 0.5 }, 100), 30);
assert.equal(predictedTypes({ heapsK: null, heapsBeta: 0.5 }, 100), null);

assert.deepEqual(dispersionBars([0, 0.049, 0.05, 0.99, 1], 20), [2, 1, ...Array(17).fill(0), 2]);

// Lengths 2, 4, 4, 4, 5, 5, 7 and 9 have a mean of 5 and a population standard deviation of 2.
const moments = lengthMoments([2, 4, 4, 4, 5, 5, 7, 9]);
near(moments.mean, 5);
near(moments.deviation, 2);
near(moments.squaredShares, (4 + 16 * 3 + 25 * 2 + 49 + 81) / 1600);

// The derived parts of a formula agree with the result that the core gives for it.
const { balance, frequencyConcentration } = knownAnswers.overview;
const known = lengthMoments(lengths);
near(known.deviation / known.mean, balance.coefficientOfVariation!);
near(1 / known.squaredShares, balance.effectiveDocuments!);
near(frequencyConcentration.shannonEntropyBits! / maximumEntropy(knownAnswers.overview.totalTypes), frequencyConcentration.evennessJ!);

near(maximumEntropy(1024), 10);
near(naturalLogarithm(Math.E ** 2), 2);
near(maximumDispersion(100, 2000), 0.95);

// Axes and names.
assert.deepEqual(evenTicks(79, 5), [0, 20, 40, 60]);
assert.deepEqual(decadeTicks(1, 1000), [1, 10, 100, 1000]);
assert.deepEqual(decadeTicks(600, 11000, true), [1000, 2000, 5000, 10000]);
assert.deepEqual(decadeTicks(3, 7), [3, 7], "an axis inside one decade is marked at its ends");
assert.equal(fileName("Letters/first.txt"), "first.txt");
assert.equal(fileName("Letters\\first.txt"), "first.txt");

// The line at the foot of the window, while the analysis is built and afterwards.
assert.equal(buildAmount({ filesDone: 12, filesTotal: 40, tokensSeen: 90000 }), "12 of 40 files, 90,000 tokens");
assert.equal(buildAmount({ filesDone: 0, filesTotal: 1, tokensSeen: 1 }), "0 of 1 file, 1 token");
assert.equal(corpusSize({ documentCount: 40, totalTokens: 310000, totalTypes: 12150 }), "40 texts, 310,000 tokens, 12,150 types");
assert.equal(corpusSize({ documentCount: 1, totalTokens: 1, totalTypes: 1 }), "1 text, 1 token, 1 type");
const build = readFileSync(new URL("../src/features/analyse/workbench/build.ts", import.meta.url), "utf8");
assert(build.includes("`Building the analysis: ${buildAmount(event.payload)}`"));
assert(build.includes("`Analysis built from ${inputTextSourceLabel(overview.inputTextSource)}: ${corpusSize(overview)}.`"));

// The map: frequency grows to the right, even dispersion is at the top.
const layout = layOutMap({
  map: knownAnswers.map, width: 800, height: 600, scale: 1, measure: (word, size = 13) => word.length * size / 2,
});
const index = (token: string): number => knownAnswers.map.tokens.indexOf(token);
assert.equal(layout.x.length, knownAnswers.map.tokens.length);
for (const token of ["report", "council", "dear", "church"]) {
  assert(layout.x[index("the")] > layout.x[index(token)], `the is to the right of ${token}`);
  assert(layout.y[index("the")] < layout.y[index(token)], `the is above ${token}`);
}
for (const { box } of layout.words) {
  assert(box.x >= 0 && box.x + box.width <= 800 && box.y >= 0 && box.y + box.height <= 600, "written words stay inside");
}
assert.equal(nearestMark(layout, layout.x[index("dear")] + 2, layout.y[index("dear")]), index("dear"));
assert.equal(nearestMark(layout, -200, -200), null);
const written = layout.words[0]!;
assert.equal(wordAt(layout, written.box.x + 1, written.box.y + 1), written.index);

// Each arrow leads to a type on its own side, and every type but the outermost has a way out.
const sides = {
  ArrowLeft: (to: number, from: number) => layout.x[to] < layout.x[from],
  ArrowRight: (to: number, from: number) => layout.x[to] > layout.x[from],
  ArrowUp: (to: number, from: number) => layout.y[to] < layout.y[from],
  ArrowDown: (to: number, from: number) => layout.y[to] > layout.y[from],
} as const;
for (const direction of Object.keys(sides) as Array<keyof typeof sides>) {
  for (let from = 0; from < layout.x.length; from += 1) {
    const to = nearestInDirection(layout, from, direction);
    if (to !== null) assert(sides[direction](to, from), `${direction} from ${knownAnswers.map.tokens[from]}`);
  }
}
assert.notEqual(nearestInDirection(layout, index("the"), "ArrowDown"), null, "the outermost type is not a dead end");
assert.equal(nearestInDirection(layout, index("the"), "ArrowRight"), null);
