import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const palette = readFileSync(new URL("../src/styles/foundations/figure-palettes.css", import.meta.url), "utf8");
const marks = readFileSync(new URL("../src/styles/plots/marks.css", import.meta.url), "utf8");
const figure = readFileSync(new URL("../src/plots/figure.ts", import.meta.url), "utf8");
const render = readFileSync(new URL("../src/plots/render.ts", import.meta.url), "utf8");
const interactions = readFileSync(new URL("../src/styles/plots/interactions.css", import.meta.url), "utf8");
const corpus = readFileSync(new URL("../src/styles/features/corpus.css", import.meta.url), "utf8");

const livePalette = palette.match(/\.cw-overview-figure\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
for (const role of [
  "observed", "model-fit", "statistical-reference", "target", "coverage-trajectory", "selected", "attention",
  ...Array.from({ length: 9 }, (_, index) => `density-${index}`),
  ...Array.from({ length: 5 }, (_, index) => `composition-${index}`),
  "rank-band-top10", "rank-band-11-100", "rank-band-101-1000", "rank-band-1001-10000", "rank-band-tail",
  ...Array.from({ length: 10 }, (_, index) => `profile-${index}`),
  "witness",
]) {
  assert.match(livePalette, new RegExp(`--cw-plot-${role}:`), `live figure palette must define ${role}`);
}
assert.doesNotMatch(palette, /data-figure-palette/);
assert.match(livePalette, /--cw-plot-witness:\s*var\(--cw-viz-overlay\)/);

for (const fallback of ["cw-plot-point", "cw-plot-fit", "cw-plot-ramp-4"]) {
  assert.match(marks, new RegExp(`var\\(--cw-plot-[^)]+, var\\(--${fallback}\\)\\)`), `missing semantic fallback to ${fallback}`);
}

assert.match(interactions, /\.cw-plot-svg\.cw-plot-export-static[\s\S]*animation:\s*none/);
assert.match(figure, /prepareStaticExportClone\(exportedSvg\)/);
assert.doesNotMatch(render, /"animation(?:-delay)?"|"transition"/, "live timing must not be serialized");

assert.match(corpus, /\.corpus-method \{[^}]*border-left: 1px solid var\(--cw-corpus-line\)/);
