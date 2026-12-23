import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const palette = readFileSync(new URL("../src/styles/foundations/figure-palettes.css", import.meta.url), "utf8");
const marks = readFileSync(new URL("../src/styles/plots/marks.css", import.meta.url), "utf8");
const fixture = readFileSync(new URL("./visual/overview-suite-fixture.ts", import.meta.url), "utf8");
const figure = readFileSync(new URL("../src/plots/figure.ts", import.meta.url), "utf8");
const render = readFileSync(new URL("../src/plots/render.ts", import.meta.url), "utf8");
const interactions = readFileSync(new URL("../src/styles/plots/interactions.css", import.meta.url), "utf8");
const figures = readFileSync(new URL("../src/styles/plots/figures.css", import.meta.url), "utf8");
const corpus = readFileSync(new URL("../src/styles/features/corpus.css", import.meta.url), "utf8");
const analyse = readFileSync(new URL("../src/styles/features/analyse.css", import.meta.url), "utf8");

const livePalette = palette.match(/\.cw-overview-figure\s*,[^\{]*\{([\s\S]*?)\n\}/)?.[1] ?? "";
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
assert.doesNotMatch(livePalette, /data-figure-palette/);
for (const mode of ["theme", "colorBlind", "monochrome"]) {
  assert.match(palette, new RegExp(`data-figure-palette=["']${mode}["']`));
}
assert.match(livePalette, /--cw-plot-witness:\s*var\(--cw-viz-overlay\)/);
assert.match(figure, /exportMount\.dataset\.figurePalette = paletteMode/);
assert.doesNotMatch(figure, /figure\.dataset\.figurePalette = paletteMode/);

for (const fallback of ["cw-plot-point", "cw-plot-fit", "cw-plot-ramp-4"]) {
  assert.match(marks, new RegExp(`var\\(--cw-plot-[^)]+, var\\(--${fallback}\\)\\)`), `missing semantic fallback to ${fallback}`);
}

assert.match(fixture, /getComputedStyle\(figure\)\.getPropertyValue/);
assert.match(fixture, /browser-black computed/);
assert.match(fixture, /insufficient computed fill variation/);
assert.match(fixture, /hidden control occupies layout/);
assert.match(fixture, /cw-plot-ecdf-line/);
assert.match(interactions, /\.cw-plot-svg\.cw-plot-export-static[\s\S]*animation:\s*none/);
assert.match(figure, /prepareStaticExportClone\(exportedSvg\)/);
assert.doesNotMatch(render, /"animation(?:-delay)?"|"transition"/, "live timing must not be serialized");
assert.match(fixture, /cw-plot-density-cell:not\(\.is-zero\)/);

assert.doesNotMatch(interactions, /scale\(1\.15\)/);
assert.match(interactions, /cw-plot-point[\s\S]*transform: scale\(1\.04\)/);
for (const selector of ["cw-plot-density-cell", "cw-plot-bar", "cw-plot-composition-segment"]) {
  const hoverRule = interactions.match(new RegExp(`\\.${selector}[\\s\\S]*?\\{([\\s\\S]*?)\\}`))?.[1] ?? "";
  assert.doesNotMatch(hoverRule, /transform:\s*scale\(/, `${selector} hover must not distort plot geometry`);
}
const lollipopRule = interactions.match(/\.cw-plot-point\.is-lollipop[\s\S]*?\{([\s\S]*?)\}/)?.[1] ?? "";
assert.doesNotMatch(lollipopRule, /transform:\s*scale\(/, "lollipop hover must not move its endpoint off the stem");
assert.match(interactions, /cw-plot-tooltip[\s\S]*transition: opacity var\(--motion-fast\) var\(--motion-easing\)/);
assert.match(interactions, /prefers-reduced-motion: reduce[\s\S]*\.cw-plot-tooltip[\s\S]*transition: none/);
assert.equal(render.match(/renderInteractionLayer\(svg, geometry\.box, true\)/g)?.length, 4);
assert.equal(render.match(/renderInteractionLayer\(svg, geometry\.box, false\)/g)?.length, 4);
assert.match(render, /renderInteractionLayer\(svg, geometry\.box, geometry\.crosshairEnabled\)/);
assert.match(figures, /\.cw-overview-figure-teaching \.analysis-glossary-term[\s\S]*border-bottom: 0/);
assert.match(figures, /\.cw-overview-figure-teaching \.analysis-glossary-detail[\s\S]*background: transparent/);
assert.match(corpus, /\.corpus-method \{[^}]*border-left: 1px solid var\(--cw-corpus-line\)/);
assert.match(analyse, /\.analysis-glossary-detail[\s\S]*border-left: 0;[\s\S]*background: transparent/);
assert.doesNotMatch(analyse, /\.analysis-glossary-detail\s*\{[^}]*border-left:\s*2px solid var\(--accent-color\)/s);
assert.doesNotMatch(analyse, /\.analysis-glossary-term\s*\{[^}]*border-bottom:\s*1px dotted/s);
