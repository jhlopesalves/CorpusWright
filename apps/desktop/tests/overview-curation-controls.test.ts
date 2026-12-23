import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const shell = readFileSync(new URL("../src/features/analyse/workbench/shell.ts", import.meta.url), "utf8");
const profile = readFileSync(new URL("../src/features/analyse/corpus/profile.ts", import.meta.url), "utf8");
const corpusFigures = readFileSync(new URL("../src/features/analyse/corpus/figures.ts", import.meta.url), "utf8");
const method = readFileSync(new URL("../src/features/analyse/corpus/method.ts", import.meta.url), "utf8");
const figure = readFileSync(new URL("../src/plots/figure.ts", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/styles/plots/figures.css", import.meta.url), "utf8");

/** The measures and figures of one part of the Corpus screen. */
function partSource(name: string): string {
  const start = profile.indexOf(`  #${name}(): HTMLElement {`);
  assert.notEqual(start, -1, `missing part ${name}`);
  return profile.slice(start, profile.indexOf("\n  }\n", start));
}

function functionSource(name: string): string {
  const start = shell.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `missing ${name}`);
  const bodyStart = shell.indexOf("{", start);
  let depth = 0;
  for (let index = bodyStart; index < shell.length; index += 1) {
    if (shell[index] === "{") depth += 1;
    if (shell[index] === "}") depth -= 1;
    if (depth === 0) return shell.slice(start, index + 1);
  }
  throw new Error(`unterminated ${name}`);
}

assert.match(figure, /document\.createElement\("figure"\)/);
assert.match(figure, /document\.createElement\("figcaption"\)/);
assert.doesNotMatch(figure, /document\.createElement\("section"\)[\s\S]{0,100}cw-overview-figure/);
assert.match(figure, /figure\.appendChild\(header\)[\s\S]*controlRow[\s\S]*figure\.append\(body, caption\)/);
assert.match(figure, /field\.appendChild\(createControlLabel\(label\)\)[\s\S]*group\.className = "cw-overview-segmented-control"/);
assert.doesNotMatch(figure, /group\.appendChild\(createControlLabel/);

assert.doesNotMatch(shell, /createFigurePaletteToolbar|Figure palette/);
for (const option of ["Current theme colours", "Colour-blind-safe colours", "Monochrome / print"]) {
  assert(figure.includes(option), `missing export colour option: ${option}`);
}

assert.match(shell, /xScale: isLength \? state\.xScale : "linear"/);
assert.doesNotMatch(shell, /"X scale"/);
assert.doesNotMatch(shell, /"Q–Q reference"/);
assert.doesNotMatch(shell, /"Y",\s*\[\{ value: "share"/);
assert.doesNotMatch(shell, /"Labels",\s*\[/);
assert.doesNotMatch(shell, /"Class bands",\s*\[/);
assert.doesNotMatch(shell, /"Marginals",\s*\[/);
assert.doesNotMatch(shell, /"Thresholds",\s*\[/);
assert.doesNotMatch(shell, /"Frequency",\s*\[\s*\{ value: "rate"/);
assert.doesNotMatch(shell, /"Fit",\s*\[/);

assert.match(shell, /createOverviewSegmentedControl\(\s*"Coverage target"/);
assert.match(shell, /createOverviewSegmentedControl\(\s*"View"/);
assert.doesNotMatch(shell, /createOverviewFigureOptions|Figure options/);
assert.match(shell, /manualControl\.hidden = state\.view !== "histogram" \|\| state\.histogramRule !== "manual"/);
assert.doesNotMatch(shell, /Dispersion roster|stopwords: "show", sort: "frequency"|Show 30 more/);

const populationPanel = functionSource("renderAnalysisPopulation");
for (const unit of ["Tokens", "Types", "Documents"]) {
  assert.match(populationPanel, new RegExp(`label: "${unit}"`));
  assert.doesNotMatch(populationPanel, new RegExp(`label: "${unit}"[^\n]+glossaryId`));
}
assert.equal(profile.match(/#measure\("Types"/g)?.length, 1, "The number of types has one place");
/** Check that a part gives a measure, and that its name opens its method. */
function assertMeasure(part: string, name: string, term: string): void {
  const line = partSource(part).split(/(?=this\.#measure\()/).find((source) => source.startsWith(`this.#measure("${name}"`));
  assert(line, `missing measure in ${part}: ${name}`);
  assert(line.includes(`"${term}")`), `${name} must open the method ${term}`);
}
assertMeasure("vocabulary", "Median MATTR", "mattr");
assertMeasure("vocabulary", "Median MTLD", "mtld");
const unplacedCounts = functionSource("renderUnplacedCounts");
assert.doesNotMatch(unplacedCounts, /label: "MATTR"[\s\S]{0,160}glossaryId: "mattr"/);
assert.match(unplacedCounts, /label: "MTLD"[\s\S]{0,300}glossaryId: "mtld"/);
assert.doesNotMatch(partSource("frequency"), /types cover/);
assertMeasure("frequency", "Entropy", "shannonEntropy");
assertMeasure("frequency", "Normalised entropy", "normalisedEntropy");
assertMeasure("frequency", "Equivalent vocabulary", "effectiveVocabulary");
assertMeasure("length", "Gini", "giniCoefficient");
assertMeasure("length", "Coefficient of variation", "coefficientOfVariation");
assertMeasure("length", "Effective texts", "effectiveDocuments");
for (const [part, term] of [["frequency", "zipfFit"], ["vocabulary", "heapsFit"]] as const) {
  assert.equal(partSource(part).split(`"${term}"`).length, 2, `Only the figure opens the method ${term}`);
}
assert.match(shell, /explanation: createFigureExplanation\("zipfFit"\)/);
const dispersionPanel = partSource("dispersion");
assert.doesNotMatch(dispersionPanel, /Types in (?:1 document|2–9 documents|10–99 documents|100\+ documents|at least|all )|Median documents per type/);
assertMeasure("dispersion", "Median DP", "griesDp");
for (const retained of ["Types with ten or more occurrences", "Number of texts in which each type occurs.", "drawRange(", "drawBands("]) {
  assert(dispersionPanel.includes(retained), `missing retained dispersion content: ${retained}`);
}
assert(functionSource("renderUnplacedOverview").includes("renderDispersionPlaneFigure"));
assert.match(corpusFigures, /`Slope −\$\{zipfExponent\.toFixed\(2\)\}, R² \$\{rSquared\.toFixed\(2\)\}`/);
assert.match(method, /V\\\\approx \$\{growth\.heapsK\.toFixed\(2\)\}/);

assert.match(styles, /grid-template-columns: minmax\(min\(540px, 100%\), 1fr\) auto/);
assert.match(styles, /cw-overview-figure-control-row/);
assert.match(styles, /cw-overview-figure-controls[\s\S]*flex-wrap: wrap/);
assert.match(styles, /\.cw-overview-control-field\[hidden\][\s\S]*display: none/);
assert.doesNotMatch(styles, /cw-overview-figure-options/);
assert.doesNotMatch(styles, /cw-overview-palette-toolbar/);

assert.match(functionSource("renderRankFrequencyFigure"), /initialControls: \{ view: "curve" \}/);
assert.match(functionSource("renderRankFrequencyFigure"), /fitVisible: controller\.controls\.view === "trend"/);
assert.doesNotMatch(functionSource("renderRankFrequencyFigure"), /alpha|r\^-/);
assert.match(functionSource("renderDispersionPlaneFigure"), /thresholdsVisible: false/);
// The count of frequent types with a high DP is stated with its threshold and its total.
assert.match(dispersionPanel, /DP is 0\.5 or higher for \$\{whole\(dispersion\.highDpFrequentTypes\)\} of the \$\{whole\(dispersion\.frequentTypes\)\}/);
