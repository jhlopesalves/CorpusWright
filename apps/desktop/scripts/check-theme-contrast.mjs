import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  findTopLevelCssBlocks,
  parseDeclarations,
  resolveCompleteThemes,
} from "./css-contracts.mjs";
import {
  colourForToken,
  compositeColours,
  contrastRatio,
  deltaE76,
  rgbToLab,
} from "./colour-contracts.mjs";
import { loadStyleGraph } from "./style-graph.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptDir, "..");
const themesPath = path.join(desktopRoot, "src/styles/foundations/themes.css");
const palettesPath = path.join(desktopRoot, "src/styles/foundations/figure-palettes.css");

const corpusChecks = [
  ...["ink", "text", "placeholder", "accent"].map(role => ({
    label: `corpus ${role} on the dark area`, fg: `--cw-corpus-field-${role}`, bg: "--cw-corpus-field", min: 4.5,
  })),
  { label: "corpus search field line", fg: "--cw-corpus-field-line", bg: "--cw-corpus-field", min: 2 },
  { label: "corpus map label", fg: "--cw-corpus-map-label", bg: "--cw-corpus-field", min: 4.5 },
  { label: "corpus map word", fg: "--cw-corpus-map-word", bg: "--cw-corpus-field", min: 4.5 },
  { label: "corpus point information", fg: "--cw-corpus-tip-ink", bg: "--cw-corpus-tip", min: 4.5 },
  ...["ink", "soft", "accent", "quality", "length", "vocabulary", "frequency", "dispersion"].map(role => ({
    label: `corpus ${role} on the page`, fg: `--cw-corpus-${role}`, bg: "--cw-corpus-surface", min: 4.5,
  })),
  ...["ink", "soft"].map(role => ({
    label: `corpus ${role} on a hovered row`, fg: `--cw-corpus-${role}`, bg: "--cw-corpus-wash", min: 4.5,
  })),
  { label: "corpus button text", fg: "--cw-corpus-surface", bg: "--cw-corpus-accent", min: 4.5 },
  ...Array.from({ length: 10 }, (_, step) => ({
    label: `corpus map colour ${step}`, fg: `--cw-corpus-map-${step}`, bg: "--cw-corpus-field", min: 3,
  })),
  ...Array.from({ length: 10 }, (_, step) => ({
    label: `corpus DP colour ${step}`, fg: `--cw-corpus-dispersion-${step}`, bg: "--cw-corpus-surface", min: 3,
  })),
];

export const contrastChecks = [
  { label: "main text on app background", fg: "--text-color", bg: "--bg-color", min: 4.5 },
  { label: "main text on panel", fg: "--text-color", bg: "--panel-bg", min: 4.5 },
  { label: "small muted text on app background", fg: "--text-muted", bg: "--bg-color", min: 4.5 },
  { label: "small muted text on panel", fg: "--text-muted", bg: "--panel-bg", min: 4.5 },
  { label: "result-table header text", fg: "--cw-result-table-header-text", bg: "--cw-result-table-header-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
  { label: "result-table body text on base row", fg: "--cw-result-table-body-text", bg: "--cw-result-table-row-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
  { label: "result-table body text on alternate row", fg: "--cw-result-table-body-text", bg: "--cw-result-table-row-alt-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
  { label: "result-table muted text on base row", fg: "--cw-result-table-muted-text", bg: "--cw-result-table-row-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
  { label: "result-table muted text on alternate row", fg: "--cw-result-table-muted-text", bg: "--cw-result-table-row-alt-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
  { label: "selected table text", fg: "--cw-text-selected", bg: "--cw-result-table-active-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
  { label: "tooltip text", fg: "--text-color", bg: "--cw-surface-elevated", min: 4.5 },
  { label: "tooltip muted text", fg: "--text-muted", bg: "--cw-surface-elevated", min: 4.5 },
  { label: "KWIC node on base row", fg: "--accent-color", bg: "--cw-result-table-row-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
  { label: "KWIC node on alternate row", fg: "--accent-color", bg: "--cw-result-table-row-alt-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
  ...[1, 2, 3].flatMap(level => [
    { label: `KWIC Sort ${level} on base row`, fg: `--cw-kwic-sort-${level}`, bg: "--cw-result-table-row-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
    { label: `KWIC Sort ${level} on alternate row`, fg: `--cw-kwic-sort-${level}`, bg: "--cw-result-table-row-alt-surface", bgBase: "--cw-result-table-surface", min: 4.5 },
  ]),
  { label: "primary button text", fg: "--cw-primary-text", bg: "--cw-primary-bg", min: 4.5 },
  { label: "danger button text", fg: "--cw-danger-button-text", bg: "--cw-danger-bg", min: 4.5 },
  { label: "danger text", fg: "--cw-danger-text", bg: "--bg-color", min: 4.5 },
  { label: "warning text", fg: "--cw-warning-text", bg: "--bg-color", min: 4.5 },
  { label: "informational text", fg: "--cw-info-text", bg: "--bg-color", min: 4.5 },
  { label: "success text", fg: "--cw-success-text", bg: "--bg-color", min: 4.5 },
  { label: "mixed category text", fg: "--cw-category-mixed-text", bg: "--bg-color", min: 4.5 },
  { label: "numeric category text", fg: "--cw-category-numeric-text", bg: "--bg-color", min: 4.5 },
  { label: "current search match", fg: "--cw-search-current-text", bg: "--cw-search-current-bg", min: 4.5 },
  { label: "focus indicator on app background", fg: "--focus-ring", bg: "--bg-color", min: 3 },
  { label: "focus indicator on panel", fg: "--focus-ring", bg: "--panel-bg", min: 3 },
  { label: "result-table bar against track", fg: "--cw-result-table-bar", bg: "--cw-result-table-track", bgBase: "--cw-result-table-surface", min: 3 },
  { label: "position-profile bar on base row", fg: "--cw-position-profile-bar", bg: "--cw-result-table-row-surface", bgBase: "--cw-result-table-surface", min: 3 },
  { label: "position-profile bar on alternate row", fg: "--cw-position-profile-bar", bg: "--cw-result-table-row-alt-surface", bgBase: "--cw-result-table-surface", min: 3 },
  { label: "plot point on panel", fg: "--cw-plot-point", bg: "--panel-bg", min: 3 },
  { label: "model-fit line on panel", fg: "--cw-theme-plot-model-fit", bg: "--panel-bg", min: 3 },
  { label: "statistical reference on panel", fg: "--cw-theme-plot-statistical-reference", bg: "--panel-bg", min: 3 },
  { label: "selected target on panel", fg: "--cw-theme-plot-target", bg: "--panel-bg", min: 3 },
  { label: "coverage trajectory on panel", fg: "--cw-theme-plot-coverage-trajectory", bg: "--panel-bg", min: 3 },
  ...Array.from({ length: 5 }, (_, level) => ({
    label: `plot ramp ${level} on panel`,
    fg: `--cw-plot-ramp-${level}`,
    bg: "--panel-bg",
    min: 3,
  })),
];

const frameChecks = [
  ...["name", "control", "view", "view-active", "unavailable"].map(role => ({
    label: `frame ${role} on the bar`, fg: `--cw-frame-${role}`, bg: "--cw-frame-bar", min: 4.5,
  })),
  { label: "frame control in use", fg: "--cw-frame-control-active", bg: "--cw-frame-control-active-surface", min: 4.5 },
  { label: "line under the current view", fg: "--cw-frame-current-line", bg: "--cw-frame-bar", min: 3 },
  { label: "focus on the bar", fg: "--cw-frame-focus", bg: "--cw-frame-bar", min: 3 },
  ...["menu", "menu-hover"].flatMap(ground => [
    { label: `frame menu text on ${ground}`, fg: "--cw-frame-menu-text", bg: `--cw-frame-${ground}`, min: 4.5 },
    { label: `frame menu focus on ${ground}`, fg: "--cw-frame-menu-focus", bg: `--cw-frame-${ground}`, min: 3 },
  ]),
  { label: "frame menu secondary text", fg: "--cw-frame-menu-muted", bg: "--cw-frame-menu", min: 4.5 },
];

const componentChecks = [
  { label: "node ink", fg: "--cw-node-ink", bg: "--cw-node-bg", min: 4.5 },
  { label: "node underline", fg: "--cw-node-line", bg: "--cw-node-bg", min: 3 },
  { label: "selection ink", fg: "--cw-selected-ink", bg: "--cw-selected-bg", min: 4.5 },
  { label: "Original Text label", fg: "--cw-original-ink", bg: "--cw-original-bg", min: 4.5 },
  { label: "Processed Text label", fg: "--cw-processed-ink", bg: "--cw-processed-bg", min: 4.5 },
  { label: "collocation ink", fg: "--cw-collocate-text", bg: "--cw-collocate-bg", bgBase: "--panel-bg", min: 4.5 },
  { label: "muted status ink", fg: "--cw-neutral-text", bg: "--cw-neutral-bg", bgBase: "--panel-bg", min: 4.5 },
  { label: "warning ink", fg: "--cw-warning-text", bg: "--cw-warning-bg", bgBase: "--panel-bg", min: 4.5 },
  { label: "danger ink in a status", fg: "--cw-danger-text", bg: "--cw-danger-bg-subtle", bgBase: "--panel-bg", min: 4.5 },
  { label: "accent ink on hover", fg: "--cw-accent-ink", bg: "--cw-interaction-bg-hover", min: 4.5 },
  { label: "number of a file", fg: "--cw-text-metadata", bg: "--bg-color", min: 4.5 },
  { label: "field boundary on app", fg: "--cw-field-border", bg: "--bg-color", min: 3 },
  { label: "field boundary on panel", fg: "--cw-field-border", bg: "--panel-bg", min: 3 },
];

const wrightChecks = [
  ...["active", "selected", "range", "source", "target", "success", "warning", "muted"].flatMap(role => [
    { label: `${role} ink`, fg: `--visual-${role}-ink`, bg: `--visual-${role}-bg`, min: 4.5 },
    { label: `${role} line`, fg: `--visual-${role}-line`, bg: `--visual-${role}-bg`, min: 3 },
  ]),
  ...["app", "surface", "surface-subtle", "header", "hover", "selected"].flatMap(ground =>
    ["primary", "secondary", "tertiary"].map(role => ({
      label: `${role} text on ${ground}`, fg: `--color-text-${role}`, bg: `--color-${ground}`, min: 4.5,
    })),
  ),
  ...["hover", "selected", "surface", "surface-subtle", "accent-subtle"].map(ground => ({
    label: `accent ink on ${ground}`, fg: "--color-accent-ink", bg: `--color-${ground}`, min: 4.5,
  })),
  ...["surface", "surface-subtle"].flatMap(ground =>
    Array.from({ length: 5 }, (_, level) => ({
      label: `Wright chart step ${level} on ${ground}`, fg: `--chart-seq-${level}`, bg: `--color-${ground}`, min: 3,
    })),
  ),
  { label: "primary text during hover", fg: "--color-on-accent", bg: "--color-accent-hover", min: 4.5 },
];

const paletteRoleTokens = {
  theme: [
    "--cw-plot-point", "--cw-theme-plot-model-fit", "--cw-theme-plot-statistical-reference", "--cw-theme-plot-target",
    "--cw-viz-overlay-strong", "--cw-danger-text",
    "--cw-viz-overlay",
    "--cw-viz-density-8", "--cw-plot-ramp-0", "--cw-plot-ramp-4",
    "--cw-theme-plot-coverage-trajectory",
  ],
  colorBlind: [
    "--cw-plot-point", "--cw-theme-plot-model-fit", "--cw-theme-plot-statistical-reference", "--cw-theme-plot-target",
    "--cw-viz-overlay-strong", "--cw-danger-text",
    "--cw-viz-overlay",
    "--cw-viz-density-8", "--cw-plot-ramp-0", "--cw-plot-ramp-4",
    "--cw-theme-plot-coverage-trajectory",
  ],
  monochrome: [
    "--text-color", "--text-color", "--text-muted", "--text-color",
    "--text-color", "--text-color",
    "--text-color",
    "--text-color", "--text-muted", "--text-color",
    "--text-color",
  ],
};

const paletteRoleLabels = [
  "observed", "model fit", "statistical reference", "selected target", "selected", "attention",
  "witness",
  "density high", "composition low", "composition high",
  "coverage trajectory",
];

const paletteChecks = Object.entries(paletteRoleTokens).flatMap(([mode, tokens]) =>
  tokens.map((fg, index) => ({
    label: `${mode}: ${paletteRoleLabels[index]}`, fg, bg: "--panel-bg", min: 3,
  })),
);

function measureContrast(declarations, { fg, bg, bgBase }) {
  const background = opaqueTokenColour(bg, declarations, bgBase);
  const foreground = compositeColours(colourForToken(fg, declarations), background);
  return contrastRatio(foreground, background);
}

export function validateThemeContrast(themes, checks = contrastChecks) {
  const failures = [];
  for (const theme of themes) {
    for (const check of checks) {
      try {
        const ratio = measureContrast(theme.declarations, check);
        if (ratio < check.min) {
          failures.push(`${theme.id}: ${check.label} is ${ratio.toFixed(2)}:1, expected at least ${check.min}:1`);
        }
      } catch (error) {
        failures.push(`${theme.id}: ${check.label} could not parse ${check.fg} / ${check.bg}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return failures;
}

function opaqueTokenColour(token, declarations, backdropToken) {
  const colour = colourForToken(token, declarations);
  if (colour.a >= 1) return colour;
  if (!backdropToken || backdropToken === token) throw new Error(`${token} is translucent without a backdrop contract`);
  const backdrop = opaqueTokenColour(backdropToken, declarations, "--bg-color");
  return compositeColours(colour, backdrop);
}

const FREQUENCY_TOKENS = [
  "--cw-viz-frequency-hapax",
  "--cw-viz-frequency-dis",
  "--cw-viz-frequency-mid",
  "--cw-viz-frequency-repeated",
  "--cw-viz-frequency-frequent",
];
const REACH_TOKENS = Array.from({ length: 10 }, (_, index) => `--cw-viz-reach-${index}`);
const DENSITY_TOKENS = Array.from({ length: 9 }, (_, index) => `--cw-plot-density-${index}`);
const WRIGHT_ROLE_PAIRS = [
  ["--cw-viz-data", "observed data"],
  ["--cw-viz-overlay", "overlay"],
  ["--cw-theme-plot-statistical-reference", "statistical reference"],
];
const KWIC_SORT_TOKENS = [
  ["--cw-kwic-sort-1", "KWIC Sort 1"],
  ["--cw-kwic-sort-2", "KWIC Sort 2"],
  ["--cw-kwic-sort-3", "KWIC Sort 3"],
];

function extractPaletteModeDeclarations(figurePaletteSource) {
  const blocks = findTopLevelCssBlocks(figurePaletteSource);
  return {
    theme: parseDeclarations(blocks.find(block => block.selector.includes(".cw-overview-figure"))?.body ?? ""),
    colorBlind: parseDeclarations(blocks.find(block => block.selector.includes('[data-figure-palette="colorBlind"]'))?.body ?? ""),
    monochrome: parseDeclarations(blocks.find(block => block.selector.includes('[data-figure-palette="monochrome"]'))?.body ?? ""),
  };
}

function colourKey(colour) {
  return `${Math.round(colour.r * 1000)},${Math.round(colour.g * 1000)},${Math.round(colour.b * 1000)},${Math.round(colour.a * 1000)}`;
}

function minAdjacentDeltaE(colours) {
  let minimum = Number.POSITIVE_INFINITY;
  for (let index = 1; index < colours.length; index += 1) {
    minimum = Math.min(minimum, deltaE76(colours[index - 1], colours[index]));
  }
  return minimum;
}

function minPairwiseDeltaE(colours) {
  let minimum = Number.POSITIVE_INFINITY;
  for (let left = 0; left < colours.length; left += 1) {
    for (let right = left + 1; right < colours.length; right += 1) {
      minimum = Math.min(minimum, deltaE76(colours[left], colours[right]));
    }
  }
  return minimum;
}

function isMonotonicLightness(colours, direction = "either") {
  const lightnesses = colours.map(colour => rgbToLab(colour).l);
  const decreasing = lightnesses.every((value, index) => index === 0 || value < lightnesses[index - 1]);
  const increasing = lightnesses.every((value, index) => index === 0 || value > lightnesses[index - 1]);
  if (direction === "decreasing") return decreasing;
  if (direction === "increasing") return increasing;
  return decreasing || increasing;
}

function measureAnalyticalScales(themes, figurePaletteSource) {
  const paletteModes = extractPaletteModeDeclarations(figurePaletteSource);
  const failures = [];
  const reportRows = [];
  let densityModeChecks = 0;
  let witnessChromaticChecks = 0;
  let themeRampChecks = 0;
  let wrightSeparationChecks = 0;

  for (const theme of themes) {
    const panel = colourForToken("--panel-bg", theme.declarations);
    const panelLightness = rgbToLab(panel).l;
    const expectedDensityDirection = panelLightness >= 50 ? "decreasing" : "increasing";

    for (const mode of ["theme", "colorBlind", "monochrome"]) {
      const effective = new Map([
        ...theme.declarations,
        ...paletteModes.theme,
        ...paletteModes[mode],
      ]);
      const densities = DENSITY_TOKENS.map(token => colourForToken(token, effective));
      const lightnesses = densities.map(colour => rgbToLab(colour).l);
      const monotonic = isMonotonicLightness(densities, expectedDensityDirection);
      const span = Math.abs(lightnesses[8] - lightnesses[0]);
      const adjacentMin = minAdjacentDeltaE(densities);
      const stop0Distance = deltaE76(densities[0], panel);
      densityModeChecks += 1;

      if (!monotonic) {
        failures.push(`${theme.id} (${mode}): density ramp L* must be strictly ${expectedDensityDirection} from panel L*=${panelLightness.toFixed(1)}`);
      }
      if (span < 60) {
        failures.push(`${theme.id} (${mode}): density ramp L* span is ${span.toFixed(1)}, expected at least 60`);
      }
      if (adjacentMin < 6) {
        failures.push(`${theme.id} (${mode}): density ramp minimum adjacent deltaE76 is ${adjacentMin.toFixed(2)}, expected at least 6`);
      }
      if (stop0Distance > 10) {
        failures.push(`${theme.id} (${mode}): density stop 0 is deltaE76 ${stop0Distance.toFixed(2)} from panel, expected at most 10`);
      }
      reportRows.push({
        themeId: theme.id,
        label: `density (${mode})`,
        value: `span ${span.toFixed(1)}, adj >= ${adjacentMin.toFixed(1)}, d0 ${stop0Distance.toFixed(1)}`,
      });

      if (mode !== "monochrome") {
        const witness = colourForToken("--cw-plot-witness", effective);
        const witnessMin = Math.min(...densities.map(density => deltaE76(witness, density)));
        witnessChromaticChecks += 1;
        if (witnessMin < 40) {
          failures.push(`${theme.id} (${mode}): plane witness minimum deltaE76 from density stops is ${witnessMin.toFixed(2)}, expected at least 40`);
        }
        reportRows.push({
          themeId: theme.id,
          label: `witness vs density (${mode})`,
          value: `min deltaE76 ${witnessMin.toFixed(1)}`,
        });
      }
    }

    const frequency = FREQUENCY_TOKENS.map(token => colourForToken(token, theme.declarations));
    const frequencyDistinct = new Set(frequency.map(colourKey)).size;
    const frequencyAdjacentMin = minAdjacentDeltaE(frequency);
    if (frequencyDistinct !== 5) {
      failures.push(`${theme.id}: frequency ramp resolved ${frequencyDistinct} distinct colours, expected 5`);
    }
    if (frequencyAdjacentMin < 6) {
      failures.push(`${theme.id}: frequency ramp minimum adjacent deltaE76 is ${frequencyAdjacentMin.toFixed(2)}, expected at least 6`);
    }

    const reach = REACH_TOKENS.map(token => colourForToken(token, theme.declarations));
    const reachDistinct = new Set(reach.map(colourKey)).size;
    const reachAdjacentMin = minAdjacentDeltaE(reach);
    if (reachDistinct !== 10) {
      failures.push(`${theme.id}: reach ramp resolved ${reachDistinct} distinct colours, expected 10`);
    }
    if (reachAdjacentMin < 6) {
      failures.push(`${theme.id}: reach ramp minimum adjacent deltaE76 is ${reachAdjacentMin.toFixed(2)}, expected at least 6`);
    }

    const tableSurface = opaqueTokenColour("--cw-result-table-surface", theme.declarations, "--panel-bg");
    const track = compositeColours(colourForToken("--cw-result-table-track", theme.declarations), tableSurface);
    const baseRow = compositeColours(colourForToken("--cw-result-table-row-surface", theme.declarations), tableSurface);
    const altRow = compositeColours(colourForToken("--cw-result-table-row-alt-surface", theme.declarations), tableSurface);
    const trackBaseDelta = deltaE76(track, baseRow);
    const trackAltDelta = deltaE76(track, altRow);
    if (trackBaseDelta < 3) {
      failures.push(`${theme.id}: table track vs base row deltaE76 is ${trackBaseDelta.toFixed(2)}, expected at least 3`);
    }
    if (trackAltDelta < 3) {
      failures.push(`${theme.id}: table track vs alternate row deltaE76 is ${trackAltDelta.toFixed(2)}, expected at least 3`);
    }
    themeRampChecks += 3;
    reportRows.push(
      { themeId: theme.id, label: "frequency ramp", value: `adj >= ${frequencyAdjacentMin.toFixed(1)}` },
      { themeId: theme.id, label: "reach ramp", value: `adj >= ${reachAdjacentMin.toFixed(1)}` },
      { themeId: theme.id, label: "table track separation", value: `base ${trackBaseDelta.toFixed(1)}, alt ${trackAltDelta.toFixed(1)}` },
    );

    if (theme.id.startsWith("wright-")) {
      if (!isMonotonicLightness(frequency)) {
        failures.push(`${theme.id}: frequency ramp L* is not strictly monotonic`);
      }
      if (!isMonotonicLightness(reach)) {
        failures.push(`${theme.id}: reach ramp L* is not strictly monotonic`);
      }
      for (const [name, tokens, colours] of [
        ["frequency", FREQUENCY_TOKENS, frequency],
        ["reach", REACH_TOKENS, reach],
      ]) {
        for (let index = 0; index < colours.length; index += 1) {
          const ratio = contrastRatio(colours[index], panel);
          if (ratio < 3) {
            failures.push(`${theme.id}: ${name} stop ${index} (${tokens[index]}) is ${ratio.toFixed(2)}:1 on panel, expected at least 3:1`);
          }
        }
      }
      const roleColours = WRIGHT_ROLE_PAIRS.map(([token]) => colourForToken(token, theme.declarations));
      const roleMinDelta = minPairwiseDeltaE(roleColours);
      if (roleMinDelta < 20) {
        failures.push(`${theme.id}: observed / overlay / statistical-reference minimum pairwise deltaE76 is ${roleMinDelta.toFixed(2)}, expected at least 20`);
      }
      const sortColours = KWIC_SORT_TOKENS.map(([token]) => colourForToken(token, theme.declarations));
      const sortMinDelta = minPairwiseDeltaE(sortColours);
      if (sortMinDelta < 30) {
        failures.push(`${theme.id}: KWIC sort minimum pairwise deltaE76 is ${sortMinDelta.toFixed(2)}, expected at least 30`);
      }
      wrightSeparationChecks += 4;
      reportRows.push(
        { themeId: theme.id, label: "Wright role separation", value: `min deltaE76 ${roleMinDelta.toFixed(1)}` },
        { themeId: theme.id, label: "KWIC sort separation", value: `min deltaE76 ${sortMinDelta.toFixed(1)}` },
      );
    }
  }

  return {
    failures,
    reportRows,
    counts: {
      densityModeChecks,
      witnessChromaticChecks,
      themeRampChecks,
      wrightSeparationChecks,
    },
  };
}

export function validateAnalyticalScales(themes, figurePaletteSource) {
  return measureAnalyticalScales(themes, figurePaletteSource).failures;
}

const graph = await loadStyleGraph();
const themesModule = graph.modules.find(module => module.path === themesPath);
if (!themesModule) throw new Error("The style graph does not import foundations/themes.css");
const palettesModule = graph.modules.find(module => module.path === palettesPath);
if (!palettesModule) throw new Error("The style graph does not import foundations/figure-palettes.css");
const wrightModule = graph.modules.find(module => module.path.endsWith("/foundations/wright-tokens.css"));
if (!wrightModule) throw new Error("The style graph does not import the Wright token source");
const frameModule = graph.modules.find(module => module.path.endsWith("/foundations/frame-colours.css"));
if (!frameModule) throw new Error("The style graph does not import foundations/frame-colours.css");
const corpusModule = graph.modules.find(module => module.path.endsWith("/foundations/corpus-colours.css"));
if (!corpusModule) throw new Error("The style graph does not import foundations/corpus-colours.css");
const themes = resolveCompleteThemes(
  themesModule.contents,
  [wrightModule, frameModule, corpusModule].map(module => module.contents).join("\n"),
);
const failures = [];
if (themes.length !== 4) failures.push(`expected exactly 4 complete themes, found ${themes.length}`);
if (contrastChecks.length !== 44) failures.push(`expected exactly 44 contrast checks, found ${contrastChecks.length}`);
failures.push(...validateThemeContrast(themes));
failures.push(...validateThemeContrast(themes, frameChecks));
failures.push(...validateThemeContrast(themes, corpusChecks));
failures.push(...validateThemeContrast(themes, componentChecks));
failures.push(...validateThemeContrast(themes, paletteChecks));
failures.push(...validateThemeContrast(themes.filter(theme => theme.id.startsWith("wright-")), wrightChecks));
const analytical = measureAnalyticalScales(themes, palettesModule.contents);
failures.push(...analytical.failures);

if (failures.length) {
  console.error("Theme contrast check failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Theme contrast check passed for exactly ${themes.length} complete themes (${contrastChecks.length} base checks and ${Object.keys(paletteRoleTokens).length * paletteRoleLabels.length} theme × palette role checks each).`);
console.log(`Each theme passed ${frameChecks.length} frame, ${corpusChecks.length} corpus and ${componentChecks.length} component pairings.`);
console.log(`Wright passed ${wrightChecks.length} additional pairings per variant.`);
console.log(`Analytical scale checks passed (${analytical.counts.densityModeChecks} theme × mode density checks, ${analytical.counts.witnessChromaticChecks} chromatic witness checks, ${analytical.counts.themeRampChecks} theme ramp/track checks, ${analytical.counts.wrightSeparationChecks} Wright separation/monotonicity checks).`);

if (process.argv.includes("--report")) {
  const names = themes.map(theme => theme.id);
  console.log(`\n| Pairing | Ink / ground | Minimum | ${names.join(" | ")} |`);
  console.log(`|---|---|---:|${names.map(() => "---:").join("|")}|`);
  const sharedChecks = [...contrastChecks, ...frameChecks, ...corpusChecks, ...componentChecks, ...paletteChecks];
  for (const check of [...sharedChecks, ...wrightChecks]) {
    const ratios = themes.map(theme => {
      if (wrightChecks.includes(check) && !theme.id.startsWith("wright-")) return "—";
      return `${measureContrast(theme.declarations, check).toFixed(2)}:1`;
    });
    console.log(`| ${check.label} | \`${check.fg}\` / \`${check.bg}\` | ${check.min}:1 | ${ratios.join(" | ")} |`);
  }
  const metricsByLabel = new Map();
  for (const row of analytical.reportRows) {
    if (!metricsByLabel.has(row.label)) metricsByLabel.set(row.label, new Map());
    metricsByLabel.get(row.label).set(row.themeId, row.value);
  }
  console.log(`\n| Analytical scale check | ${names.join(" | ")} |`);
  console.log(`|---|${names.map(() => "---|").join("")}`);
  for (const [label, perTheme] of metricsByLabel) {
    console.log(`| ${label} | ${names.map(name => perTheme.get(name) ?? "—").join(" | ")} |`);
  }
}
