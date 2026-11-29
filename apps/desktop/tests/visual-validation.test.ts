import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { findTopLevelCssBlocks, resolveCompleteThemes, parseDeclarations } from "../scripts/css-contracts.mjs";
import {
  colourForToken,
  contrastRatio,
  deltaE76,
} from "../scripts/colour-contracts.mjs";
import { loadStyleGraph } from "../scripts/style-graph.mjs";
import {
  MINIMUM_RAMP_DELTA_E_76,
  validateVisualContracts,
} from "../scripts/visual-contracts.mjs";

const desktopRoot = path.resolve("apps/desktop");
const graph = await loadStyleGraph(new URL("../src/styles.css", import.meta.url));
const themesPath = path.join(desktopRoot, "src/styles/foundations/themes.css");
const themeSource = graph.modules.find(module => module.path === themesPath)?.contents ?? "";
const figurePaletteSource = graph.modules.find(module => module.path.endsWith("figure-palettes.css"))?.contents ?? "";
const typescriptSources = ["figure.ts", "render.ts", "svg-export.ts"].map(file => ({
  path: path.join(desktopRoot, "src/plots", file),
  contents: readFileSync(path.join(desktopRoot, "src/plots", file), "utf8"),
}));

assert.deepEqual(validateVisualContracts({
  modules: graph.modules,
  desktopRoot,
  themeSource,
  typescriptSources,
}), []);

const invalidCss = `
.cw-plot-point.is-excluded { stroke-color: red; }
.fixture-focus { outline: 2px solid var(--cw-interaction-focus-ring); box-shadow: var(--cw-interaction-focus-outline); }
.fixture-type { font-size: 13px; font-weight: 650; }
.fixture-spinner { animation: fixture-spin 1s linear infinite; }
.fixture-point { opacity: 0; animation: fixture-in 1s forwards; }
`;
const invalidThemeSource = themeSource.replace("--cw-plot-ramp-4: #502678", "--cw-plot-ramp-4: #413e96");
const invalid = validateVisualContracts({
  modules: [...graph.modules, { path: path.join(desktopRoot, "src/styles/features/invalid-fixture.css"), contents: invalidCss }],
  desktopRoot,
  themeSource: invalidThemeSource,
  typescriptSources: [...typescriptSources, { path: "fixture.ts", contents: "const FIGURE_TITLE_FONT_SIZE = 17; const weight = 650;" }],
  exportFixtures: [{
    path: "fixture.svg",
    contents: '<svg style="fill:var(--cw-plot-point);stroke:color-mix(in srgb, red, blue);color:color(srgb 1 0 0)"></svg>',
  }],
});
for (const expected of [
  "invalid stroke-color",
  "focus-shadow token used in outline",
  "focus-outline token used as box shadow",
  "raw numeric font-size",
  "numeric interface font-weight",
  "exactly one generic owner",
  "indefinite animation fixture-spin lacks",
  "leaves .fixture-point transparent",
  "export identity typography constant",
  "intermediate weight 650",
  "unresolved CSS variable",
  "unresolved color-mix paint",
  "non-portable color(srgb) paint",
  "exact duplicate plot-ramp steps",
]) {
  assert(invalid.some(violation => violation.includes(expected)), `fixture must trigger ${expected}`);
}

const wrightSource = graph.modules.find(module => module.path.endsWith("/foundations/wright-tokens.css"))?.contents ?? "";
const themes = resolveCompleteThemes(themeSource, wrightSource);
assert.equal(themes.length, 4);
for (const theme of themes) {
  const panel = colourForToken("--panel-bg", theme.declarations);
  const ramps = Array.from({ length: 5 }, (_, index) => colourForToken(`--cw-plot-ramp-${index}`, theme.declarations));
  assert.equal(new Set(ramps.map(colour => `${colour.r},${colour.g},${colour.b},${colour.a}`)).size, 5, `${theme.id} ramps must be distinct`);
  for (const [index, ramp] of ramps.entries()) {
    assert(contrastRatio(ramp, panel) >= 3, `${theme.id} ramp ${index} must contrast with the plot surface`);
    if (index > 0) {
      assert(
        deltaE76(ramps[index - 1]!, ramp) >= MINIMUM_RAMP_DELTA_E_76,
        `${theme.id} ramps ${index - 1}/${index} must remain perceptually distinct`,
      );
    }
  }
}

const paletteBlocks = findTopLevelCssBlocks(figurePaletteSource);
const scientificRoles = parseDeclarations(paletteBlocks.find((block) => block.selector.includes(".cw-overview-figure"))?.body ?? "");
const monochromeRoles = parseDeclarations(paletteBlocks.find((block) => block.selector.includes('[data-figure-palette="monochrome"]'))?.body ?? "");
for (const theme of themes) {
  const monochromeDeclarations = new Map([...theme.declarations, ...scientificRoles, ...monochromeRoles]);
  const monochromeDensity = Array.from({ length: 9 }, (_, index) => colourForToken(`--cw-plot-density-${index}`, monochromeDeclarations));
  assert.equal(new Set(monochromeDensity.map((colour) => `${colour.r},${colour.g},${colour.b}`)).size, 9, `${theme.id} monochrome density must have 9 distinct stops`);
  const chromaticProfile = Array.from({ length: 10 }, (_, index) => colourForToken(`--cw-plot-profile-${index}`, new Map([...theme.declarations, ...scientificRoles])));
  assert.equal(new Set(chromaticProfile.map((colour) => `${colour.r},${colour.g},${colour.b}`)).size, 10, `${theme.id} profile must resolve 10 distinct reach colours`);
  for (let index = 1; index < chromaticProfile.length; index += 1) {
    assert(deltaE76(chromaticProfile[index - 1]!, chromaticProfile[index]!) >= MINIMUM_RAMP_DELTA_E_76);
  }
}
for (const [variant, themeId] of [["light", "wright-light"], ["dark", "wright-dark"]] as const) {
  const theme = themes.find((candidate) => candidate.id === themeId)!;
  const declarations = new Map([...theme.declarations, ...scientificRoles]);
  const panel = colourForToken("--panel-bg", declarations);
  const observed = colourForToken("--cw-plot-observed", declarations);
  const modelFit = colourForToken("--cw-plot-model-fit", declarations);
  const statisticalReference = colourForToken("--cw-plot-statistical-reference", declarations);
  const target = colourForToken("--cw-plot-target", declarations);
  const coverageTrajectory = colourForToken("--cw-plot-coverage-trajectory", declarations);
  assert(contrastRatio(observed, panel) >= 4.5, `${variant} observed series must contrast with the plot surface`);
  assert(contrastRatio(modelFit, panel) >= 4.5, `${variant} model fit must contrast with the plot surface`);
  assert(contrastRatio(statisticalReference, panel) >= 4.5, `${variant} statistical reference must contrast with the plot surface`);
  assert(contrastRatio(target, panel) >= 4.5, `${variant} selected target must contrast with the plot surface`);
  assert(contrastRatio(coverageTrajectory, panel) >= 4.5, `${variant} coverage trajectory must contrast with the plot surface`);
  assert(deltaE76(observed, modelFit) >= 24, `${variant} observed and model-fit series must remain distinct`);
  assert(deltaE76(modelFit, statisticalReference) >= 12, `${variant} model fit and statistical reference must remain distinct`);
  const density = Array.from({ length: 9 }, (_, index) => colourForToken(`--cw-plot-density-${index}`, declarations));
  assert.equal(new Set(density.map((colour) => `${colour.r},${colour.g},${colour.b}`)).size, 9);
  for (let index = 1; index < density.length; index += 1) {
    assert(deltaE76(density[index - 1]!, density[index]!) >= MINIMUM_RAMP_DELTA_E_76);
  }
  const profile = Array.from({ length: 10 }, (_, index) => colourForToken(`--cw-plot-profile-${index}`, declarations));
  assert.equal(new Set(profile.map((colour) => `${colour.r},${colour.g},${colour.b}`)).size, 10);
  for (let index = 1; index < profile.length; index += 1) {
    assert(deltaE76(profile[index - 1]!, profile[index]!) >= MINIMUM_RAMP_DELTA_E_76);
  }
  assert(profile.every((colour) => contrastRatio(colour, panel) >= 3), `${variant} profile bands must remain readable against internal panel-coloured text`);
  const witness = colourForToken("--cw-plot-witness", declarations);
  assert(contrastRatio(witness, panel) >= 4.5, `${variant} witness ink must contrast with the plane surface`);
  const rankBands = ["top10", "11-100", "101-1000", "1001-10000", "tail"]
    .map((role) => colourForToken(`--cw-plot-rank-band-${role}`, declarations));
  assert.equal(new Set(rankBands.map((colour) => `${colour.r},${colour.g},${colour.b}`)).size, 5, `${variant} rank bands must be discrete`);
}
for (let index = 0; index < 9; index += 1) {
  assert.equal(scientificRoles.get(`--cw-plot-density-${index}`), `var(--cw-viz-density-${index})`, `density role ${index} must map to --cw-viz-density-${index}`);
}
assert.equal(Array.from({ length: 10 }, (_, index) => scientificRoles.has(`--cw-plot-profile-${index}`)).filter(Boolean).length, 10);
assert.equal(scientificRoles.get("--cw-plot-composition-foreground-low"), "var(--panel-bg)", "low-ramp composition foreground must resolve to the panel background");
const annotationsSource = readFileSync(new URL("../src/styles/plots/legends-and-annotations.css", import.meta.url), "utf8");
assert.match(annotationsSource, /fill:\s*var\(--cw-plot-composition-foreground-low,\s*var\(--panel-bg\)\)/, "low-ramp composition fallback uses panel-bg");
assert.match(annotationsSource, /\.cw-plot-composition-entry\.is-wide:is\(\s*\.cw-plot-ramp-0,\s*\.cw-plot-ramp-1\s*\)\s*\.cw-plot-composition-label/);
assert.match(annotationsSource, /\.cw-plot-composition-entry\.is-medium:is\(\s*\.cw-plot-ramp-0,\s*\.cw-plot-ramp-1\s*\)\s*\.cw-plot-composition-label\.is-category/);
assert.doesNotMatch(annotationsSource, /\.cw-plot-composition-entry:is\(\.cw-plot-ramp-0,\s*\.cw-plot-ramp-1\)\s*\.cw-plot-composition-label\s*\{/);
assert.match(annotationsSource, /\.cw-plot-composition-entry\.is-medium \.is-detail,\s*\.cw-plot-composition-entry\.is-narrow \.is-category,\s*\.cw-plot-composition-entry\.is-zero \.is-category\s*\{\s*fill:\s*var\(--text-muted\);/);

const marksSource = readFileSync(new URL("../src/styles/plots/marks.css", import.meta.url), "utf8");
assert.match(marksSource, /\.cw-plot-svg\[data-plot-id="overview-lexical-spectrum"\]\s*\.cw-plot-point:not\(\.is-pinned\)\s*\{\s*stroke-width:\s*0\.55;\s*\}/);

const contrastOutput = execFileSync("node", ["scripts/check-theme-contrast.mjs"], {
  cwd: desktopRoot,
  encoding: "utf8",
});
assert.match(contrastOutput, /exactly 4 complete themes \(44 base checks and 33 theme × palette role checks each\)/);
assert.match(contrastOutput, /Analytical scale checks passed \(12 theme × mode density checks, 8 chromatic witness checks, 12 theme ramp\/track checks, 8 Wright separation\/monotonicity checks\)/);
const visualOutput = execFileSync("node", ["scripts/check-visual-contracts.mjs"], {
  cwd: desktopRoot,
  encoding: "utf8",
});
assert.match(visualOutput, /Visual contract check passed/);
