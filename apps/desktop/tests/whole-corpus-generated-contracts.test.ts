import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const generated = (name: string): string =>
  readFileSync(new URL(`../src/generated/${name}.ts`, import.meta.url), "utf8");
const analysis = readFileSync(new URL("../src/features/analyse/ipc.ts", import.meta.url), "utf8");

const profile = generated("CorpusProfile");
assert.match(profile, /documentLengths: Array<number>/);
assert.match(profile, /frequencySpectrum: Array<FrequencySpectrumPoint>/);
assert.match(profile, /coverageCurve: Array<CoverageCurvePoint>/);
assert.match(profile, /dispersionBands: Array<DispersionBand>/);
assert.match(profile, /widespreadTypes: ProfileTypeList/);
assert.match(generated("DispersionBand"), /maximumFrequency: number \| null/);
assert.match(generated("DispersionBand"), /percentiles: DispersionPercentiles \| null/);

const map = generated("VocabularyMap");
assert.match(map, /tokens: Array<string>/);
for (const column of ["frequencies", "documentFrequencies", "dispersions"]) {
  assert.match(map, new RegExp(`${column}: Array<number>`));
}
assert.match(map, /truncated: boolean/);

const group = generated("DocumentGroup");
assert.match(group, /name: string \| null/);
assert.match(group, /path: string \| null/);
assert.match(group, /documentIds: Array<number>/);
assert.match(group, /tokenCount: number/);

assert.match(generated("GroupFrequencyQuery"), /tokens: Array<string>/);
assert.match(generated("GroupFrequencyRow"), /counts: Array<number>/);
assert.match(generated("GroupFrequencyResult"), /rows: Array<GroupFrequencyRow>/);

for (const [name, answer, command] of [
  ["CorpusProfile", "CorpusProfile", "query_corpus_profile_command"],
  ["VocabularyMap", "VocabularyMap", "query_vocabulary_map_command"],
  ["DocumentGroup", "DocumentGroup[]", "query_document_groups_command"],
  ["GroupFrequencyResult", "GroupFrequencyResult", "query_group_frequencies_command"],
]) {
  assert.match(analysis, new RegExp(`generated/${name}\\.js`), `ipc.ts must consume generated ${name}`);
  assert.ok(analysis.includes(`invoke<${answer}>("${command}"`), `ipc.ts must wrap ${command}`);
}
