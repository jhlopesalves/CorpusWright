import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  annotationCandidates,
  innerLegendCandidates,
  layoutBoxesOverlap,
  scoreLayoutCandidate,
} from "../src/plots/layout.ts";
import {
  buildCompositionStripGeometry,
  buildDispersionGeometry,
  placeLabels,
} from "../src/plots/model.ts";

const bounds = { x: 0, y: 0, width: 200, height: 120 };
const obstacle = { x: 40, y: 20, width: 60, height: 20 };
assert(layoutBoxesOverlap({ x: 50, y: 25, width: 20, height: 10 }, obstacle));
assert(!layoutBoxesOverlap({ x: 130, y: 80, width: 20, height: 10 }, obstacle));
assert(scoreLayoutCandidate({ x: 50, y: 25, width: 20, height: 10 }, [obstacle], bounds)
  > scoreLayoutCandidate({ x: 130, y: 80, width: 20, height: 10 }, [obstacle], bounds));
assert(scoreLayoutCandidate({ x: -10, y: 0, width: 20, height: 10 }, [], bounds) >= 1_000_000);
assert.deepEqual(annotationCandidates()[0], { dx: 0, dy: 0, displacementPenalty: 0 });

const innerBounds = { x: 78, y: 64, width: 602, height: 226 };
const legendBox = { width: 164, height: 48 };
const legendCandidates = innerLegendCandidates(innerBounds, legendBox);
assert.deepEqual(legendCandidates.map((candidate) => candidate.name), [
  "upper-left",
  "upper-right",
  "lower-left",
  "lower-right",
]);
assert(legendCandidates.every((candidate) =>
  candidate.x >= innerBounds.x
  && candidate.y >= innerBounds.y
  && candidate.x + legendBox.width <= innerBounds.x + innerBounds.width
  && candidate.y + legendBox.height <= innerBounds.y + innerBounds.height
));

const dominantSegments = [
  { key: "dominant", label: "1 document", count: 211_271, rampIndex: 0 },
  ...Array.from({ length: 9 }, (_, index) => ({
    key: `narrow-${index}`,
    label: `${index + 2}–${index + 3} documents`,
    count: index === 8 ? 0 : 8_500 + index * 111,
    rampIndex: Math.min(5, index + 1),
  })),
];
const dominantTotal = dominantSegments.reduce((sum, segment) => sum + segment.count, 0);
const strip = buildCompositionStripGeometry({
  segments: dominantSegments,
  total: dominantTotal,
  x: 78,
  y: 18,
  width: 602,
});
assert.equal(strip.segments.length, 10);
assert.equal(strip.segments[0]?.datum.label, "1 document");
assert.equal(strip.segments[0]?.staticDetail.includes("211,271"), true);
assert.equal(strip.segments.at(-1)?.width, 0);
assert(Math.abs(strip.segments.reduce((sum, segment) => sum + segment.width, 0) - 602) < 1e-9);

const profile = buildDispersionGeometry({
  buckets: dominantSegments.map((segment, index) => ({
    key: segment.key,
    label: segment.label,
    lowerBound: index + 1,
    upperBound: index + 1,
    count: segment.count,
    share: dominantTotal > 0 ? segment.count / dominantTotal : 0,
  })),
  totalTypes: dominantTotal,
  totalDocuments: 100,
  cumulativeCallout: { count: 655, examples: ["the", "and"] },
});
assert(profile.compositionStrip);
assert.equal(profile.compositionStrip.segments.length, 10);
assert(profile.cumulativeCallout);
assert(profile.cumulativeCallout.y > profile.compositionStrip.y + profile.compositionStrip.height);
assert(profile.box.margin.top > profile.cumulativeCallout.y + profile.cumulativeCallout.height);
assert(profile.box.height < 700, "content-derived profile height must not become giant whitespace");

const evenStrip = buildCompositionStripGeometry({
  total: 100,
  x: 10,
  y: 20,
  width: 500,
  segments: [
    { key: "a", label: "A", count: 20, rampIndex: 0 },
    { key: "b", label: "B", count: 30, rampIndex: 2 },
    { key: "c", label: "C", count: 50, rampIndex: 5 },
  ],
});
assert.equal(evenStrip.segments.reduce((sum, segment) => sum + segment.width, 0), 500);
assert.equal(evenStrip.segments.reduce((sum, segment) => sum + segment.datum.count, 0), 100);
assert.throws(
  () => buildCompositionStripGeometry({
    total: 4,
    x: 0,
    y: 0,
    width: 100,
    segments: [
      { key: "a", label: "A", count: 1, rampIndex: 0 },
      { key: "b", label: "B", count: 2, rampIndex: 1 },
    ],
  }),
  /expected 4/,
);

const placed = placeLabels(
  [
    { x: 20, y: 20, text: "low", priority: 1, candidates: [{ dx: 0, dy: 0, anchor: "start" }] },
    { x: 50, y: 20, text: "none", candidates: [{ dx: 0, dy: 0, anchor: "start" }] },
    { x: 80, y: 20, text: "high", priority: 10, candidates: [{ dx: 0, dy: 0, anchor: "start" }] },
  ],
  [],
  { left: 0, top: 0, right: 200, bottom: 100 },
  2,
);
assert.deepEqual(placed.map((label) => label.text), ["high", "low"], "labels are placed in order of priority, within their limit");

const layoutSource = readFileSync(new URL("../src/plots/layout.ts", import.meta.url), "utf8");
assert.match(layoutSource, /getComputedTextLength\(\)/);
assert.match(layoutSource, /getBBox\(\)/);
assert.match(layoutSource, /external-rail/);
assert.match(layoutSource, /cw-plot-label-leader is-layout-generated/);
assert.match(layoutSource, /placeOccupancyAwareLegends/);
assert.match(layoutSource, /readInnerPlotBounds/);
assert.match(layoutSource, /samplePlotPathObstacles/);
assert.match(layoutSource, /layoutCompositionStripLabels/);
