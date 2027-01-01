// Compares every field of the native and compiled command responses.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const [native, binding, wasm, ...directories] = process.argv.slice(2);
if (!native || !binding || !wasm)
  throw new Error("Usage: node parity.mjs NATIVE BINDING WASM [CORPUS_PATH...]");
const { default: init, BrowserWorkspace, ...others } = await import(pathToFileURL(binding).href);
assert.equal("BrowserAppWorkspace" in others, false, "the engine of the Playground has no projects");
await init({ module_or_path: await readFile(wasm) });

const all = { allDocuments: true, ids: [], excludedIds: [] };
const selection = { allDocuments: false, ids: [0, 2], excludedIds: [] };
const { createDefaultCleaningConfig } = await import("../../../apps/desktop/src/features/prepare/cleaning/config.ts");
const cleaningConfig = createDefaultCleaningConfig();
const frequency = {
  selection: all, query: "", matchMode: "contains", minimumFrequency: 1,
  tokenClass: "all", hideStopwords: false, groupBy: "surface", caseFold: true,
  language: null, posFilter: null, sortKey: "frequency", sortDirection: "desc",
  offset: 0, limit: 20,
};
const search = {
  selection: all, query: "the", windowTokens: 5, offset: 0, limit: 20,
  includeRows: true, includeDistribution: true, distributionLimit: 20,
  sortKeys: ["right1", "left1"],
};

function commands(language, query, variant) {
  const common = { corpusVersion: 1, cleaningConfig };
  const row = { selection: all, row: { unit: "stem", token: query, tokenClass: "all", language }, limit: 20 };
  return [
    ["build_analysis_corpus_command", { request: { ...common, indices: null, buildSignature: "parity" } }],
    ["get_analysis_build_status_command", common],
    ["compute_corpus_overview_command", common],
    ["query_corpus_profile_command", common],
    ["query_vocabulary_map_command", { ...common, minimumFrequency: 1 }],
    ["query_document_groups_command", common],
    ["query_frequency_list_command", { ...common, query: { ...frequency, language } }],
    ["query_frequency_list_command", { ...common, query: { ...frequency, selection, groupBy: "stem", language } }],
    ["query_group_frequencies_command", { ...common, query: { tokens: [query, variant], tokenClass: "all", caseFold: true, language } }],
    ["query_term_forms_command", { ...common, query: row }],
    ["query_term_top_documents_command", { ...common, query: row }],
    ["query_analysis_documents_command", { ...common, query: "", selection, offset: 0, limit: 20 }],
    ["query_term_distribution_command", { ...common, ...frequency, selection, token: query }],
    ["query_overview_distribution_command", { ...common, query: { metric: "documentLength", histogramRule: "manual", manualBinCount: 4, xScale: "linear", qqReference: "normal", maximumReturnedPointCount: 20 } }],
    ["query_overview_distribution_evidence_command", { ...common, query: { metric: "documentLength", lowerBound: null, upperBound: null, lowerInclusive: true, upperInclusive: true, descending: true, offset: 0, limit: 20 } }],
    ["query_annotated_frequency_command", { ...common, query: { selection: all, mode: "pos", offset: 0, limit: 20 } }],
    ["query_annotated_group_frequencies_command", { ...common, query: { rows: [{ mode: "pos", upos: "NOUN" }] } }],
    ["query_annotated_term_distribution_command", { ...common, query: { selection: all, selector: { mode: "pos", upos: "NOUN" }, offset: 0, limit: 20 } }],
    ["search_concordance_command", { ...common, query: { ...search, query } }],
    ["search_concordance_command", { ...common, query: { ...search, query: variant, caseSensitive: true, sortKeys: ["filePosition"] } }],
    ["search_concordance_command", { ...common, query: { ...search, query, selection, contextFilter: "café", contextFilterDirection: "both", contextFilterWindowTokens: 4 } }],
    ["search_concordance_command", { ...common, query: { ...search, query: "café" } }],
    ["search_concordance_command", { ...common, query: { ...search, query: language === "en" ? "can't" : "d'água" } }],
    ["query_concordance_profile_command", { ...common, query: { selection: all, query, intervals: 18 } }],
    ["query_concordance_collocations_command", { ...common, query: { selection: all, query, language, span: 4, minCooccurrence: 1, minCollocateFrequency: 1, limit: 20 } }],
    ["query_concordance_collocations_command", { ...common, query: { selection, query, language, span: 4, minCooccurrence: 1, minCollocateFrequency: 1, limit: 20, sortMeasure: "mi3", sortDirection: "asc" } }],
    ["query_concordance_collocations_command", { ...common, query: { selection: all, query, language, span: 4, minCooccurrence: 1, minCollocateFrequency: 1, limit: 20 } }],
    ["expand_concordance_context_command", { ...common, query: { documentIndex: 0, tokenIndex: 0, nodeTokenLength: 1, windowTokens: 10 } }],
    ["parse_ngrams_input_command", { input: `${query}, café` }],
    ["query_ngrams_summary_command", { ...common, query: { input: `${query}, café`, selection: all } }],
    ["query_ngrams_places_command", { ...common, query: { input: `${query}, café`, selection, bins: 64 } }],
    ["query_ngrams_neighbours_command", { ...common, query: { input: `${query}, café`, selection: all, after: true, wide: true, focus: 0 } }],
    ["query_ngrams_forms_command", { ...common, query: { input: `${query}|café`, selection: all, offset: 0, limit: 20 } }],
    ["query_ngrams_lines_command", { ...common, query: { input: query, selection: all, queryIndex: 0, filter: null, sort: "right", offset: 0, limit: 20 } }],
    ["query_ngrams_time_command", { ...common, query: { input: query, selection: all, periodYears: 10 } }],
    ["query_ngrams_sequences_command", { ...common, query: { selection: all, length: 2, minimumTexts: 1, includeStopwordsOnly: true, sort: "count", offset: 0, limit: 20 } }],
  ];
}

let floatDifferences = 0;
let maximumScaledDifference = 0;
function compare(actual, expected, path) {
  if (typeof expected === "number" && typeof actual === "number") {
    if (actual === expected) return;
    // All integer fields are exact. Numeric implementations of transcendentals
    // can differ between the native and WebAssembly targets by a few ULPs.
    assert.ok(!(Number.isInteger(actual) && Number.isInteger(expected)), path);
    const scaled = Math.abs(actual - expected) / Math.max(1, Math.abs(actual), Math.abs(expected));
    // The binomial DP reference subtracts large log factorials before
    // exponentiating. On the full British corpus this amplifies a few ULPs
    // in the platform logarithms to about 1.8e-12 on a unit interval.
    const tolerance = /randomDispersion$/i.test(path) ? 5e-12 : 64 * Number.EPSILON;
    assert.ok(scaled <= tolerance, `${path}: ${actual} != ${expected}`);
    floatDifferences++;
    maximumScaledDifference = Math.max(maximumScaledDifference, scaled);
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), path);
    assert.equal(actual.length, expected.length, path);
    for (let i = 0; i < expected.length; i++) compare(actual[i], expected[i], `${path}[${i}]`);
  } else if (expected !== null && typeof expected === "object") {
    assert.ok(actual !== null && typeof actual === "object" && !Array.isArray(actual), path);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), path);
    for (const key of Object.keys(expected)) compare(actual[key], expected[key], `${path}.${key}`);
  } else {
    assert.equal(actual, expected, path);
  }
}

const fixtures = [
  { language: "en", texts: [
    ["letters/a.txt", "The café can't open. The park is quiet. The café is open now."],
    ["letters/b.txt", "the tree grew tall. THE children can't go."],
    ["conversation/c.txt", "I saw the café. The dog’s name is Rufus."],
  ], commands: commands("en", "the", "The") },
  { language: "pt", texts: [
    ["noticias/a.txt", "De manhã, o café é bom. De tarde, não. O café de Minas é óptimo."],
    ["noticias/b.txt", "de manhã, fui ao café. DE noite, choveu."],
    ["conversa/c.txt", "De repente, ela falou d'água e de pão."],
  ], commands: commands("pt", "de", "De") },
];

// Key words needs at least two texts per group and five texts for an eligible type.
const keyness = { a: { allDocuments: false, ids: [0, 1, 2, 3, 4], excludedIds: [] },
  b: null, tokenClass: "includeSingles", language: "en" };
const keyCommon = { corpusVersion: 1, cleaningConfig };
fixtures.push({ language: "en", texts: [
  ...Array.from({ length: 5 }, (_, i) => [`a/${i}.txt`, ("YES yes alpha common the ").repeat(6+i)]),
  ...Array.from({ length: 5 }, (_, i) => [`b/${i}.txt`, ("no beta common the ").repeat(5+i)]),
], commands: [
  ["build_analysis_corpus_command", { request: { ...keyCommon, indices: null, buildSignature: "parity-keyness" } }],
  ["query_document_groups_command", keyCommon],
  ["query_keyness_command", { ...keyCommon, query: keyness }],
  ["query_keyness_chance_command", { ...keyCommon, query: keyness }],
  ["query_keyness_word_command", { ...keyCommon, query: { comparison: keyness, word: "yes" } }],
  ["query_keyness_previews_command", { ...keyCommon, query: { comparison: keyness, words: ["yes","common","missing"] } }],
] });

// Exercise a cold, prepared index in English; retain lazy indexing in
// Portuguese so the same checks cover both paths.
fixtures[0].commands.splice(1, 0, ["prepare_concordance_index", { corpusVersion: 1, cleaningConfig }]);

for (const directory of directories) {
  const { readdir } = await import("node:fs/promises");
  const { basename, join } = await import("node:path");
  const paths = (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith(".txt"))
    .map(entry => join(entry.parentPath, entry.name).slice(directory.length + 1)).sort();
  const texts = [];
  for (const path of paths) texts.push([path, await readFile(join(directory, path), "utf8")]);
  const language = basename(basename(directory) === "texts" ? join(directory, "..") : directory) === "carolina" ? "pt" : "en";
  fixtures.push({ language, texts, commands: commands(language, language === "pt" ? "de" : "the", language === "pt" ? "De" : "The") });
}

for (const fixture of fixtures) {
  const runNative = input => {
    const result = spawnSync(native, [], {
      input: JSON.stringify(input), encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const expected = runNative(fixture);
  const groupIndex = fixture.commands.findIndex(([name]) => name === "query_document_groups_command");
  const groups = expected[groupIndex].ok;
  assert.ok(Array.isArray(groups));
  const picks = groups.map(group => ({ allDocuments: false, ids: group.documentIds, excludedIds: [] }));
  const groupCommands = picks.map(pick => ["search_concordance_command", {
    corpusVersion: 1, cleaningConfig,
    query: { ...search, query: fixture.language === "en" ? "the" : "de", selection: pick },
  }]);
  if (groupCommands.length) {
    const groupResults = runNative({ ...fixture, commands: [fixture.commands[0], ...groupCommands] });
    expected.push(...groupResults.slice(1));
    fixture.commands.push(...groupCommands);
  }
  const workspace = new BrowserWorkspace(fixture.language);
  for (const [path, text] of fixture.texts) workspace.add_text(path, text);
  for (const [index, [command, args]] of fixture.commands.entries()) {
    let actual;
    try {
      actual = { ok: JSON.parse(workspace.command(command, JSON.stringify(args), "2026-12-24T00:00:00Z")) };
    } catch (error) {
      actual = { error: String(error) };
    }
    assert.ok("ok" in expected[index], `${command}: native rejected ${JSON.stringify(expected[index])}`);
    compare(actual, expected[index], `${fixture.language}: ${command}`);
    if (command === "query_keyness_command") {
      const ask = (name, input) => JSON.parse(workspace.command(name, JSON.stringify(input), "2026-12-24T00:00:00Z"));
      ask("begin_keyness", args);
      ask("cancel_keyness_command", {});
      assert.throws(() => ask("step_keyness", {}));
      ask("begin_keyness", args);
      let answer = null, steps = 0;
      while (answer === null && steps++ < 100_000) answer = ask("step_keyness", {});
      assert.deepEqual(answer, actual.ok);
      assert.throws(() => ask("step_keyness", {}));
    }
    if (command === "query_keyness_chance_command") {
      const ask = (name, input) => JSON.parse(workspace.command(name, JSON.stringify(input), "2026-12-24T00:00:00Z"));
      ask("begin_keyness_chance", args);
      assert.equal(ask("step_keyness_chance", {}), null);
      ask("cancel_keyness_command", {});
      assert.throws(() => ask("step_keyness_chance", {}));
      ask("begin_keyness_chance", args);
      let answer = null, steps = 0;
      while (answer === null && steps++ < 100_000) answer = ask("step_keyness_chance", {});
      assert.ok(steps >= 300 && answer !== null);
      assert.deepEqual(answer, actual.ok);
      assert.throws(() => ask("step_keyness_chance", {}));
    }
  }
  console.log(`${fixture.language}: ${fixture.texts.length} texts, ${fixture.commands.length} whole command responses agree`);
  console.log(JSON.stringify(expected[0].ok.totals));
  workspace.free();
}

console.log(`Floating point differences: ${floatDifferences}; maximum scaled difference: ${maximumScaledDifference}`);
