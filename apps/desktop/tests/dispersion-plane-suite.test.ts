import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DENSITY_RAMP_STEPS,
  buildDispersionPlaneGeometry,
  dispersionPlaneMarginalCounts,
  estimateLabelBox,
} from "../src/plots/model.ts";
import { layoutBoxesOverlap } from "../src/plots/layout.ts";
import { OverviewFigureController } from "../src/plots/figure-workbench.ts";
import { colourForToken, parseColour } from "../scripts/colour-contracts.mjs";
import { findTopLevelCssBlocks, parseDeclarations, resolveCompleteThemes } from "../scripts/css-contracts.mjs";
import { loadStyleGraph } from "../scripts/style-graph.mjs";

const counts = [
  1, 0, 2, 0,
  0, 3, 0, 0,
  4, 0, 0, 5,
];
const witnesses = [
  ...Array.from({ length: 4 }, (_, index) => ({ token: `core-${index}`, frequency: 1_000 + index, documentFrequency: 10, dp: 0.1, kind: "core" as const })),
  ...Array.from({ length: 3 }, (_, index) => ({ token: `loud-${index}`, frequency: 2_000 + index, documentFrequency: 2, dp: 0.7, kind: "loudButLocal" as const })),
  ...Array.from({ length: 2 }, (_, index) => ({ token: `quiet-${index}`, frequency: 20 + index, documentFrequency: 9, dp: 0.15, kind: "quietAndEven" as const })),
  ...Array.from({ length: 2 }, (_, index) => ({ token: `rare-${index}`, frequency: 2 + index, documentFrequency: 1, dp: 0.9, kind: "rareAndLocal" as const })),
];
const plane = {
  xBins: 4,
  yBins: 3,
  freqLog10Max: 3,
  counts,
  maxCellCount: 5,
  witnesses,
  loudButLocalCount: 3,
  loudButLocalMinFrequency: 1_000,
  highDispersionThreshold: 0.5,
  reading: "fixture",
};

const marginalCounts = dispersionPlaneMarginalCounts(plane);
assert.deepEqual(marginalCounts.frequency, [5, 3, 2, 5]);
assert.deepEqual(marginalCounts.dp, [3, 3, 9]);

const logRaw = buildDispersionPlaneGeometry({
  plane,
  totalTypes: 15,
  totalTokens: 100_000,
  frequencyMode: "raw",
  densityMode: "log",
  examplesMode: "labelled",
  marginalsVisible: true,
  thresholdsVisible: true,
});
assert.deepEqual(logRaw.frequencyMarginal.map((marginal) => marginal.count), marginalCounts.frequency);
assert.deepEqual(logRaw.dpMarginal.map((marginal) => marginal.count), marginalCounts.dp);
assert.equal(logRaw.cells.length, counts.length);
assert.deepEqual(logRaw.cells.map((cell) => cell.count), counts);
assert(logRaw.cells.filter((cell) => cell.count === 0).every((cell) => cell.opacity === 0 && cell.fill === "none"));
assert(logRaw.cells.filter((cell) => cell.count > 0).every((cell) => cell.opacity === 1));
assert.equal(DENSITY_RAMP_STEPS, 9);
assert(new Set(logRaw.cells.filter((cell) => cell.count > 0).map((cell) => cell.fill)).size >= 5);
assert.equal(logRaw.cells.find((cell) => cell.count === 1)?.fill, "var(--cw-plot-density-0)");
assert.equal(logRaw.cells.find((cell) => cell.count === 5)?.fill, "var(--cw-plot-density-8)");
for (const intermediateCount of [2, 3, 4]) {
  assert.match(logRaw.cells.find((cell) => cell.count === intermediateCount)?.fill ?? "", /^color-mix\(in srgb, var\(--cw-plot-density-\d+\)/);
}
const styleGraph = await loadStyleGraph(new URL("../src/styles.css", import.meta.url));
const themeCss = styleGraph.modules.find((module) => module.path.endsWith("/foundations/themes.css"))?.contents ?? "";
const wrightCss = styleGraph.modules.find((module) => module.path.endsWith("/foundations/wright-tokens.css"))?.contents ?? "";
const paletteCss = styleGraph.modules.find((module) => module.path.endsWith("/foundations/figure-palettes.css"))?.contents ?? "";
const paletteBlocks = findTopLevelCssBlocks(paletteCss);
const themePalette = parseDeclarations(paletteBlocks.find((block) => block.selector.includes(".cw-overview-figure"))?.body ?? "");
const monochromePalette = parseDeclarations(paletteBlocks.find((block) => block.selector.includes('data-figure-palette="monochrome"'))?.body ?? "");
for (const theme of resolveCompleteThemes(themeCss, wrightCss)) {
  for (const palette of [themePalette, monochromePalette]) {
    const declarations = new Map([...theme.declarations, ...palette]);
    const computedFills = new Set(
      logRaw.cells
        .filter((cell) => cell.count > 0)
        .map((cell) => {
          const resolved = parseColour(cell.fill, declarations);
          return `${Math.round(resolved.r)},${Math.round(resolved.g)},${Math.round(resolved.b)}`;
        }),
    );
    assert(computedFills.size >= 5, `${theme.id} occupied density cells must resolve to at least five distinct fills`);
    const stop0 = colourForToken("--cw-plot-density-0", declarations);
    const stop8 = colourForToken("--cw-plot-density-8", declarations);
    const minFill = parseColour(logRaw.cells.find((cell) => cell.count === 1)!.fill, declarations);
    const maxFill = parseColour(logRaw.cells.find((cell) => cell.count === 5)!.fill, declarations);
    assert.deepEqual(minFill, stop0);
    assert.deepEqual(maxFill, stop8);
  }
}
for (let row = 0; row < plane.yBins; row += 1) {
  const rowCells = logRaw.cells.filter((cell) => cell.row === row).sort((left, right) => left.column - right.column);
  for (let index = 1; index < rowCells.length; index += 1) {
    assert(Math.abs(rowCells[index - 1]!.x + rowCells[index - 1]!.width - rowCells[index]!.x) < 1e-9);
  }
}
assert.equal(logRaw.densityLegend.mode, "log");
assert.equal(logRaw.densityLegend.minimum, 1);
assert.equal(logRaw.densityLegend.maximum, 5);
assert.deepEqual(logRaw.yTicks.map((tick) => tick.label), ["0", "0.25", "0.50", "0.75", "1"]);
assert.deepEqual(logRaw.yTicks.filter((tick) => tick.accessibleLabel).map((tick) => tick.accessibleLabel), ["0, more even", "1, more concentrated"]);

const linearRaw = buildDispersionPlaneGeometry({
  plane,
  totalTypes: 15,
  totalTokens: 100_000,
  densityMode: "linear",
});
assert.deepEqual(linearRaw.cells.map((cell) => cell.count), logRaw.cells.map((cell) => cell.count));
assert.equal(linearRaw.cells.find((cell) => cell.count === 3)?.t, 3 / 5);
assert.notEqual(
  linearRaw.cells.find((cell) => cell.count === 3)?.t,
  logRaw.cells.find((cell) => cell.count === 3)?.t,
);

const perMillion = buildDispersionPlaneGeometry({
  plane,
  totalTypes: 15,
  totalTokens: 100_000,
  frequencyMode: "perMillion",
});
for (const [index, cell] of perMillion.cells.entries()) {
  assert(Math.abs(cell.x - logRaw.cells[index]!.x) < 1e-9);
}
assert.equal(perMillion.xScale.domain[0] - logRaw.xScale.domain[0], 1);
assert.equal(perMillion.witnesses[0]!.rawX - logRaw.witnesses[0]!.rawX, 1);
assert.equal(perMillion.xAxisLabel, "Frequency per million (log scale)");
assert(perMillion.cells.find((cell) => cell.count > 0)?.tooltipRows.some((row) => row.startsWith("per million")));

assert(logRaw.witnesses.every((witness) => witness.shape === "circle"));
assert.deepEqual(logRaw.witnesses.map((witness) => witness.datum), witnesses);
assert(logRaw.witnesses.every((witness) => witness.className === "cw-plot-plane-witness-mark"));
assert(logRaw.witnesses.every((witness) => witness.ariaLabel?.includes(witness.datum.token)));
assert(logRaw.witnesses.every((witness) => witness.tooltipRows?.some((row) => row.startsWith("DP ")) && witness.tooltipRows?.some((row) => row.startsWith("frequency ")) && !witness.tooltipRows?.some((row) => row.startsWith("category "))));
assert.equal(logRaw.labels.filter((label) => label.text.startsWith("core-")).length, 1);
assert.equal(logRaw.labels.filter((label) => label.text.startsWith("loud-")).length, 1);
assert.equal(logRaw.labels.filter((label) => label.text.startsWith("quiet-")).length, 1);
assert.equal(logRaw.labels.filter((label) => label.text.startsWith("rare-")).length, 1);
assert(logRaw.labels.length <= 4);
assert(logRaw.witnesses.every((witness) => witness.rampIndex === undefined));
assert.deepEqual(logRaw.quadrantLabels, [], "Fixed references must not create qualitative vocabulary categories");
for (const label of logRaw.labels.filter((candidate) => !candidate.pinned)) {
  for (const threshold of logRaw.thresholdLabels) {
    assert(!layoutBoxesOverlap(estimateLabelBox(label), estimateLabelBox(threshold), 1));
  }
}
logRaw.frequencyMarginal.forEach((marginal, column) => {
  const cell = logRaw.cells.find((candidate) => candidate.column === column);
  assert(cell);
  assert(Math.abs(marginal.x - cell.x) < 1e-9);
  assert(Math.abs(marginal.width - cell.width) < 1e-9);
});
logRaw.dpMarginal.forEach((marginal, row) => {
  const cell = logRaw.cells.find((candidate) => candidate.row === row);
  assert(cell);
  assert(Math.abs(marginal.y - cell.y) < 1e-9);
  assert(Math.abs(marginal.height - cell.height) < 1e-9);
});

const pinned = buildDispersionPlaneGeometry({
  plane,
  totalTypes: 15,
  examplesMode: "labelled",
  pinnedKeys: new Set(["plane:core:core-3"]),
});
assert.equal(pinned.labels[0]?.text, "core-3");
assert.equal(pinned.labels[0]?.pinned, true);
assert.equal(pinned.witnesses.find((witness) => witness.datum.token === "core-3")?.pinned, true);
assert(pinned.labels.filter((label) => !label.pinned).length <= 4);
assert.equal(pinned.labels.filter((label) => label.pinned).length, 1);

const hiddenLayers = buildDispersionPlaneGeometry({
  plane,
  totalTypes: 15,
  examplesMode: "off",
  marginalsVisible: false,
  thresholdsVisible: false,
});
assert.equal(hiddenLayers.witnesses.length, 0);
assert.equal(hiddenLayers.labels.length, 0);
assert.equal(hiddenLayers.frequencyMarginal.length, 0);
assert.equal(hiddenLayers.dpMarginal.length, 0);
assert.equal(hiddenLayers.thresholdLines.length, 0);
assert.equal(hiddenLayers.thresholdLabels.length, 0);
assert.deepEqual(logRaw.thresholdLabels.map((label) => label.text), ["DP reference 0.50", "Frequency reference 1,000"]);

const controller = new OverviewFigureController({
  initialControls: { frequency: "raw", density: "log", examples: "labelled", marginals: "show", thresholds: "show" },
  exportMetadata: (controls) => [
    `frequency ${controls.frequency} · density ${controls.density} · examples ${controls.examples} · marginals ${controls.marginals} · thresholds ${controls.thresholds}`,
  ],
});
controller.updateControls({ frequency: "perMillion", density: "linear", examples: "points", marginals: "hide", thresholds: "hide" });
assert.deepEqual(controller.exportMetadata(), ["frequency perMillion · density linear · examples points · marginals hide · thresholds hide"]);

const shell = readFileSync(new URL("../src/features/analyse/workbench/shell.ts", import.meta.url), "utf8");
const render = readFileSync(new URL("../src/plots/render.ts", import.meta.url), "utf8");
const figure = readFileSync(new URL("../src/plots/figure.ts", import.meta.url), "utf8");
const marks = readFileSync(new URL("../src/styles/plots/marks.css", import.meta.url), "utf8");
const figures = readFileSync(new URL("../src/styles/plots/figures.css", import.meta.url), "utf8");
const legends = readFileSync(new URL("../src/styles/plots/legends-and-annotations.css", import.meta.url), "utf8");

assert.match(render, /cw-plot-density-legend/);
for (let step = 0; step < 9; step += 1) {
  assert.match(legends, new RegExp(`\\.cw-plot-density-legend-step\\.is-step-${step}\\s*\\{[^}]*--cw-plot-density-${step}`));
}
assert.doesNotMatch(render, /cw-plot-witness-legend|renderPlaneWitnessLegend/);
assert.match(render, /renderPlaneMarginals\(svg, geometry\)/);
assert.match(render, /rx: 0,[\s\S]*cw-plot-density-cell/);
assert.match(render, /"data-point-shape": "circle"/);
assert.match(render, /cw-plot-plane-witness-pin-ring/);
assert.match(marks, /cw-plot-plane-witness\s*\{[^}]*--cw-plot-witness[^}]*stroke:\s*var\(--panel-bg\)[^}]*stroke-width:\s*2\.2[^}]*fill-opacity:\s*1/s);
assert.match(marks, /cw-plot-plane-witness-pin-ring\s*\{[^}]*stroke:\s*var\(--text-color\)/s);
assert.doesNotMatch(marks, /cw-plot-witness-(?:core|loud-local|quiet-even|rare-local)/);
assert.match(marks, /data-figure-palette="monochrome"[^}]*cw-plot-plane-witness\s*\{[^}]*fill:\s*var\(--panel-bg\)[^}]*stroke:\s*var\(--text-color\)[^}]*stroke-width:\s*2/s);
assert.match(legends, /\.cw-plot-plane-witness-label\s*\{[^}]*stroke-width:\s*3px/s);
assert.match(legends, /\.cw-plot-plane-witness-label\.is-pinned\s*\{[^}]*stroke-width:\s*3\.4px/s);
assert.match(figures, /cw-overview-figure-controls[\s\S]*flex-wrap: wrap/);
assert.match(figures, /cw-overview-figure-body[\s\S]*overflow-x: auto/);
assert.match(legends, /max-width: 700px[\s\S]*is-narrow-optional:not\(\.is-pinned\)/);
assert.match(legends, /cw-plot-quadrant-label/);
assert.doesNotMatch(legends, /cw-plot-quadrant-pill/);
assert.match(figure, /cw-plot-crosshair-x, \.cw-plot-crosshair-y, \.cw-plot-tooltip/);
assert.match(figure, /target\.removeAttribute\("data-tooltip-title"\)/);
assert.doesNotMatch(render, /renderDispersionCompositionBar/);
assert.match(render, /if \(geometry\.compositionStrip\) renderCompositionStrip/);

for (const question of [
  "How unevenly is the corpus divided among documents?",
  "How much does lexical diversity vary between documents?",
  "How quickly does frequency fall as vocabulary rank increases?",
  "How much token mass is carried by the most frequent vocabulary?",
  "Which types are frequent, and which are evenly distributed across documents?",
]) {
  assert(shell.includes(question), `missing question subtitle: ${question}`);
}
assert.equal(shell.match(/captionReading:/g)?.length, 5);
assert.equal(shell.match(/explanation: createFigureExplanation/g)?.length, 4);
assert.match(shell, /isLength \? \["distributionDiagnostics" as const\] : \["mattr" as const, "distributionDiagnostics" as const\]/);
assert.equal(shell.match(/exportMetadata:/g)?.length, 4);

// Every figure of the Corpus screen has a title, a caption and a method.
const profile = readFileSync(new URL("../src/features/analyse/corpus/profile.ts", import.meta.url), "utf8");
for (const [title, term] of [
  ["Distribution of text length", "distributionDiagnostics"],
  ["Concentration of tokens", "giniCoefficient"],
  ["Frequency spectrum", "exactLexicalSpectrum"],
  ["Vocabulary growth", "heapsFit"],
  ["Lexical diversity by text", "mattr"],
  ["Rank and frequency", "zipfFit"],
  ["Coverage", "topNCoverage"],
  ["DP by frequency", "griesDp"],
  ["Number of texts", "documentFrequencySpectrum"],
]) {
  assert.match(profile, new RegExp(`title: "${title}",\\s*term: "${term}",\\s*caption: \\(\\) =>`), `missing figure: ${title}`);
}
assert.equal(profile.match(/caption: \(\) =>/g)?.length, 9);
for (const source of [shell, profile]) {
  assert.doesNotMatch(source, /representative sample/i);
  assert.doesNotMatch(source, /DP[^\n]{0,80}(?:statistically significant|significance threshold)/i);
}
