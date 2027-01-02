import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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

assert.match(figure, /document\.createElement\("figure"\)/);
assert.match(figure, /document\.createElement\("figcaption"\)/);
assert.doesNotMatch(figure, /document\.createElement\("section"\)[\s\S]{0,100}cw-overview-figure/);
assert.match(figure, /figure\.append\(header, body, caption\)/);

assert.equal(profile.match(/#measure\("Types"/g)?.length, 1, "The number of types has one place");
/** Check that a part gives a measure, and that its name opens its method. */
function assertMeasure(part: string, name: string, term: string): void {
  const line = partSource(part).split(/(?=this\.#measure\()/).find((source) => source.startsWith(`this.#measure("${name}"`));
  assert(line, `missing measure in ${part}: ${name}`);
  assert(line.includes(`"${term}")`), `${name} must open the method ${term}`);
}
assertMeasure("vocabulary", "Median MATTR", "mattr");
assertMeasure("vocabulary", "Median MTLD", "mtld");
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
const dispersionPanel = partSource("dispersion");
assert.doesNotMatch(dispersionPanel, /Types in (?:1 document|2–9 documents|10–99 documents|100\+ documents|at least|all )|Median documents per type/);
assertMeasure("dispersion", "Median DP", "griesDp");
for (const retained of ["Types with ten or more occurrences", "Number of texts in which each type occurs.", "drawRange(", "drawBands("]) {
  assert(dispersionPanel.includes(retained), `missing retained dispersion content: ${retained}`);
}
assert.match(corpusFigures, /`Slope −\$\{zipfExponent\.toFixed\(2\)\}, R² \$\{rSquared\.toFixed\(2\)\}`/);
assert.match(method, /V\\\\approx \$\{growth\.heapsK\.toFixed\(2\)\}/);

assert.match(styles, /grid-template-columns: minmax\(min\(540px, 100%\), 1fr\) auto/);
// The profile uses the random reference and no arbitrary raw-DP threshold.
assert.doesNotMatch(dispersionPanel, /DP is 0\.5 or higher/);
assert.match(profile, /with the largest positive differences/);
assert.match(profile, /No types with at least .* occurrences and DP above its random mean/);
