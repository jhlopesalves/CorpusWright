// Compares native (std::fs) and WebAssembly (MemoryFs) project and Prepare workflows byte by byte.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { readZip } from "../../../website/app-zip.mjs";

const [nativeBin, bindingPath, wasmPath] = process.argv.slice(2);
if (!nativeBin || !bindingPath || !wasmPath) {
  throw new Error("Usage: node project-parity.mjs NATIVE_FIXTURE BINDING WASM");
}

const { default: init, BrowserAppWorkspace } = await import(pathToFileURL(bindingPath).href);
await init({ module_or_path: await readFile(wasmPath) });

function checksum(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i];
    for (let b = 0; b < 8; b += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function storeZip(entries) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBytes = enc.encode(name);
    const data = typeof content === "string" ? enc.encode(content) : content;
    const sum = checksum(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    locals.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length + data.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

function makeDocx(paragraphs) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const body = paragraphs
    .map((line) => `<w:p><w:r><w:t>${esc(line)}</w:t></w:r></w:p>`)
    .join("");
  return storeZip([
    {
      name: "[Content_Types].xml",
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        "</Types>",
    },
    {
      name: "_rels/.rels",
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        "</Relationships>",
    },
    {
      name: "word/document.xml",
      content:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        `<w:body>${body}</w:body></w:document>`,
    },
  ]);
}

const enc = new TextEncoder();
const notice1 = "Copyright 2026 Synthetic Archive Press";
const notice2 = "All rights reserved for classroom distribution";

const fixtureFiles = [
  {
    relativePath: "news/report-one.txt",
    bytes: Array.from(
      enc.encode(
        [
          notice1,
          notice2,
          "Ann: Morning report on AMBER signals at the café.",
          "Bob: AMBER readings remained steady across the bay.",
        ].join("\n"),
      ),
    ),
  },
  {
    relativePath: "news/report-two.html",
    bytes: Array.from(
      enc.encode(
        `<!doctype html><html><body><p>${notice1}</p><p>${notice2}</p>` +
          "<p>AMBER &amp; quartz samples arrived at the café.</p>" +
          "<p>Ann: Evening summary confirmed every reading.</p></body></html>",
      ),
    ),
  },
  {
    relativePath: "letters/letter-one.docx",
    bytes: Array.from(
      makeDocx([
        notice1,
        notice2,
        "Dear colleague, the AMBER notes from the café reached London safely.",
        "Bob: Please keep these observations with the winter ledger.",
      ]),
    ),
  },
  {
    relativePath: "letters/letter-two.txt",
    bytes: Array.from(
      enc.encode(
        [
          notice1,
          notice2,
          "Field note mentions AMBER light above the northern ridge.",
          "Additional calm sentences stay outside the repeated header.",
        ].join("\n"),
      ),
    ),
  },
];

const inputPayload = {
  projectName: "Parity Corpus",
  language: "en",
  description: "Parity fixture across txt, html and docx.",
  files: fixtureFiles,
  searchQuery: "amber",
};

const nativeRun = spawnSync(nativeBin, [], {
  input: JSON.stringify(inputPayload),
  encoding: "utf8",
  maxBuffer: 20 * 1024 * 1024,
});
assert.equal(nativeRun.status, 0, `native fixture failed: ${nativeRun.stderr}`);
const native = JSON.parse(nativeRun.stdout);

const { createDefaultCleaningConfig } = await import(
  "../../../apps/desktop/src/features/prepare/cleaning/config.ts"
);
const defaultCfg = createDefaultCleaningConfig();

function normalise(value, root, sourcesRoot, intakeRoot) {
  if (typeof value === "string") {
    let out = value;
    if (intakeRoot && out.includes(intakeRoot)) out = out.replaceAll(intakeRoot, "<SOURCES>");
    if (sourcesRoot && out.includes(sourcesRoot)) out = out.replaceAll(sourcesRoot, "<SOURCES>");
    if (root && out.includes(root)) out = out.replaceAll(root, "<ROOT>");
    return out;
  }
  if (Array.isArray(value)) return value.map((item) => normalise(item, root, sourcesRoot, intakeRoot));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (["created_at", "updated_at", "added_at", "last_checked_at", "builtAt"].includes(k) && typeof v === "string") {
        out[k] = "<TIME>";
      } else {
        out[k] = normalise(v, root, sourcesRoot, intakeRoot);
      }
    }
    return out;
  }
  return value;
}

const rootPath = "/projects/parity-project";
const sourcesRoot = `${rootPath}/sources`;
const intakeRoot = "/intake/parity-batch";
const ws = new BrowserAppWorkspace();
ws.clear_fs();

for (const file of fixtureFiles) {
  ws.seed_file(`${intakeRoot}/${file.relativePath}`, new Uint8Array(file.bytes));
}
const intakePaths = fixtureFiles.map((f) => `${intakeRoot}/${f.relativePath}`);

function call(engine, name, args) {
  return JSON.parse(engine.command(name, JSON.stringify(args), "2026-12-27T00:00:00Z"));
}

const responses = {};
responses.inspect_project_intake_command = call(ws, "inspect_project_intake_command", {
  paths: [intakeRoot],
});
responses.create_corpus_project_command = call(ws, "create_corpus_project_command", {
  request: {
    rootPath,
    name: inputPayload.projectName,
    language: inputPayload.language,
    description: inputPayload.description,
  },
});

/** Do the work of a command step by step, and leave it after some steps when that is asked. */
let works = 0;
function work(engine, name, args, leaveAfter = Infinity) {
  const id = ++works;
  assert.equal(engine.begin_work(id, name, JSON.stringify(args), "2026-12-27T00:00:00Z"), true, name);
  for (let steps = 1; ; steps += 1) {
    const answer = engine.step_work(id);
    if (answer !== undefined) return { id, steps, answer: JSON.parse(answer) };
    if (steps >= leaveAfter) {
      engine.drop_work(id);
      return { id, steps, answer: undefined };
    }
  }
}

// An import that is left in the middle leaves the files where they were, and nothing in the project.
const IMPORT = "fast_import_project_source_files_command";
const before = ws.list_files("/");
for (let steps = 1; steps <= 2 * intakePaths.length; steps += 1) {
  assert.equal(work(ws, IMPORT, { rootPath, paths: intakePaths }, steps).answer, undefined);
  assert.equal(ws.list_files("/"), before, `the files after an import that was left at step ${steps}`);
}
responses[IMPORT] = work(ws, IMPORT, { rootPath, paths: intakePaths }).answer;
assert.equal(ws.list_files("/intake"), "[]");
const paths = fixtureFiles.map((file) => `${sourcesRoot}/${file.relativePath}`);
responses.query_project_sources_command = call(ws, "query_project_sources_command", {
  rootPath,
  query: "",
  statusFilter: null,
  kindFilter: null,
  offset: 0,
  limit: 100,
});
responses.load_project_source_records_command = call(ws, "load_project_source_records_command", {
  rootPath,
});
const corpusVersion = responses.load_project_source_records_command.corpusVersion;
responses.read_prepare_settings_command = call(ws, "read_prepare_settings_command", { rootPath });
responses.preparation_text_summaries_command = call(ws, "preparation_text_summaries_command", {
  sourcePaths: paths,
  corpusVersion,
  cleaningConfig: defaultCfg,
  exclusions: [],
});
const passages = call(ws, "scan_repeated_passages_command", {
  sourcePaths: paths,
  corpusVersion,
  cleaningConfig: defaultCfg,
  config: { minimumTexts: 3, memoryCeilingBytes: 1_288_490_188 },
});
responses.scan_repeated_passages_command = passages;
responses.cleaning_rule_effect_command = call(ws, "cleaning_rule_effect_command", {
  sourcePaths: paths,
  corpusVersion,
  cleaningConfig: defaultCfg,
  rule: "lowercase",
  exclusions: [],
});
responses.preparation_literal_counts_command = call(ws, "preparation_literal_counts_command", {
  sourcePaths: paths,
  corpusVersion,
  cleaningConfig: defaultCfg,
});
responses.speaker_labels_command = call(ws, "speaker_labels_command", {
  sourcePaths: paths,
  corpusVersion,
  cleaningConfig: defaultCfg,
});
responses.preparation_blocks_command = call(ws, "preparation_blocks_command", {
  sourcePath: paths[0],
  corpusVersion,
  cleaningConfig: defaultCfg,
  ranges: [],
});

// The application has a second workspace for its counts. It loads the same texts, follows the
// decisions of the first, and works text by text: the answers must be those of the whole commands.
const follower = new BrowserAppWorkspace();
call(follower, "load_project_source_records_command", { rootPath });
function sameWork(cfg, label) {
  const args = { sourcePaths: paths, corpusVersion, cleaningConfig: cfg, exclusions: [] };
  for (const [name, more] of [
    ["preparation_text_summaries_command", {}],
    ["preparation_literal_counts_command", {}],
    ["cleaning_rule_effect_command", { rule: "lowercase" }],
    ["cleaning_rule_effect_command", { rule: "remove_url_only_lines" }],
    ["speaker_labels_command", {}],
    ["scan_repeated_passages_command", { config: { minimumTexts: 2, memoryCeilingBytes: 1_288_490_188 } }],
  ]) {
    const { steps, answer } = work(follower, name, { ...args, ...more });
    assert.ok(steps > paths.length, `${name} must take a step for each text`);
    assert.deepStrictEqual(answer, call(ws, name, { ...args, ...more }), `${label}: ${name}`);
  }
}
sameWork(defaultCfg, "before the decisions");

const readAll = (engine, cfg, processed) => {
  const out = {};
  for (let i = 0; i < fixtureFiles.length; i += 1) {
    out[fixtureFiles[i].relativePath] = engine.read_document_text(paths[i], JSON.stringify(cfg), processed);
  }
  return out;
};

const originalTexts = readAll(ws, defaultCfg, false);
const processedTextsBefore = readAll(ws, defaultCfg, true);

const activeCfg = { ...defaultCfg, lowercase: true };
call(ws, "save_prepare_settings_command", { rootPath, cleaningConfig: activeCfg });

const candidate = passages.passages[0] ?? passages.lines[0];
assert.ok(candidate, "browser fixture must find a repeated passage or line");
const grouped = new Map();
for (const place of candidate.places) {
  const p = passages.texts[place.text];
  const list = grouped.get(p) ?? [];
  list.push({ start: place.start, end: place.end });
  grouped.set(p, list);
}
const exclusions = [...grouped.entries()].map(([sourcePath, ranges]) => ({ sourcePath, ranges }));
const replaced = call(ws, "replace_prepare_exclusions_command", {
  rootPath,
  exclusions,
  cleaningConfig: activeCfg,
});
activeCfg.prepare_exclusions_digest = replaced.digest;
responses.replace_prepare_exclusions_command = replaced;
follower.adopt_decisions();
sameWork(activeCfg, "after the decisions");

const processedTextsAfter = readAll(ws, activeCfg, true);
const all = { allDocuments: true, ids: [], excludedIds: [] };
responses.build_analysis_corpus_command = call(ws, "build_analysis_corpus_command", {
  request: {
    indices: null,
    corpusVersion,
    buildSignature: "parity-a",
    cleaningConfig: activeCfg,
  },
});
responses.query_corpus_profile_command = call(ws, "query_corpus_profile_command", {
  cleaningConfig: activeCfg,
});
responses.query_document_groups_command = call(ws, "query_document_groups_command", {
  cleaningConfig: activeCfg,
});
responses.query_frequency_list_command = call(ws, "query_frequency_list_command", {
  cleaningConfig: activeCfg,
  query: {
    selection: all,
    query: "",
    matchMode: "contains",
    minimumFrequency: 1,
    tokenClass: "all",
    hideStopwords: false,
    groupBy: "surface",
    caseFold: true,
    language: inputPayload.language,
    posFilter: null,
    sortKey: "frequency",
    sortDirection: "desc",
    offset: 0,
    limit: 30,
  },
});
responses.search_concordance_command = call(ws, "search_concordance_command", {
  cleaningConfig: activeCfg,
  query: {
    selection: all,
    query: inputPayload.searchQuery,
    windowTokens: 5,
    offset: 0,
    limit: 20,
    includeRows: true,
    includeDistribution: true,
    distributionLimit: 20,
    sortKeys: ["right1", "left1"],
  },
});

assertSameAnalysis();
function assertSameAnalysis() {
  const request = { indices: null, corpusVersion, buildSignature: "parity-a", cleaningConfig: activeCfg };
  const profile = () => call(follower, "query_corpus_profile_command", { cleaningConfig: activeCfg });
  const { buildDurationMs: _, ...followed } = work(follower, "build_analysis_corpus_command", { request }).answer;
  // A build that is left keeps the analysis before it.
  const former = profile();
  for (const steps of [1, paths.length + 1, 2 * paths.length + 1]) {
    assert.equal(work(follower, "build_analysis_corpus_command", { request }, steps).answer, undefined);
    assert.deepStrictEqual(profile(), former, `the analysis after a build that was left at step ${steps}`);
  }
  const { buildDurationMs: __, ...whole } = responses.build_analysis_corpus_command;
  assert.deepStrictEqual(followed, whole, "the analysis of the second workspace");
}

const dec = new TextDecoder();

// The export has, in one folder, the files that the desktop application writes.
const exportFolder = "Parity_corpuswright_processed_20261227_101112";
const exportWork = work(follower, "export_corpus_command", {
  indices: null, corpusVersion, outputDir: exportFolder, cleaningConfig: activeCfg,
});
assert.equal(exportWork.answer.files_exported, paths.length);
const exported = {};
for (const [name, contents] of readZip(follower.take_archive(exportWork.id))) {
  assert.ok(name.startsWith(`${exportFolder}/`), name);
  exported[name.slice(exportFolder.length + 1)] = dec.decode(contents);
}
assert.equal(follower.take_archive(exportWork.id), undefined);
work(follower, "export_corpus_command", {
  indices: null, corpusVersion, outputDir: exportFolder, cleaningConfig: activeCfg,
}, 2);
const settingsFile = dec.decode(ws.read_file(`${rootPath}/.corpuswright/prepare-settings.json`));
const exclusionsFile = dec.decode(ws.read_file(`${rootPath}/.corpuswright/prepare-exclusions.json`));

// Simulate full browser reload: keep ONLY dirty persisted project files.
const persisted = new Map();
for (const entry of JSON.parse(ws.take_dirty_paths())) {
  if (entry.exists) persisted.set(entry.path, ws.read_file(entry.path));
}

ws.clear_fs();
for (const [p, bytes] of persisted.entries()) {
  ws.seed_file(p, bytes);
}

const reopened = call(ws, "open_corpus_project_command", { path: rootPath });
const reopenedSettings = call(ws, "read_prepare_settings_command", { rootPath });
const reloadedCfg = { ...reopenedSettings };
const reloadedCorpus = call(ws, "load_project_source_records_command", { rootPath });
const reloadedExclusions = call(ws, "read_prepare_exclusions_command", {
  rootPath,
  cleaningConfig: reloadedCfg,
});
reloadedCfg.prepare_exclusions_digest = reloadedExclusions.digest;
const processedTextsAfterReload = readAll(ws, reloadedCfg, true);
const reloadedOverview = call(ws, "build_analysis_corpus_command", {
  request: {
    indices: null,
    corpusVersion: reloadedCorpus.corpusVersion,
    buildSignature: "parity-a-reload",
    cleaningConfig: reloadedCfg,
  },
});

// The file of a text that was removed can be restored until the project is closed. Afterwards it
// goes, and the others stay.
const removedPath = paths[0];
const project = JSON.parse(ws.command("query_project_sources_command", JSON.stringify({
  rootPath, query: "", statusFilter: null, kindFilter: null, offset: 0, limit: 100,
}), "2026-12-27T00:00:00Z"));
assert.equal(ws.remove_files_left(rootPath), 0);
call(ws, "remove_project_source_selection_command", {
  rootPath, session: "one", allMatching: false, query: "",
  ids: [project.items.find(({ path }) => path === removedPath).id], excludedIds: [],
});
const sourceFiles = () => JSON.parse(ws.list_files(sourcesRoot)).sort();
assert.deepStrictEqual(sourceFiles(), [...paths].sort());
assert.equal(ws.remove_files_left(rootPath), 1);
assert.deepStrictEqual(sourceFiles(), paths.slice(1).sort());

const browser = normalise(
  {
    exported,
    responses,
    originalTexts,
    processedTextsBefore,
    processedTextsAfter,
    processedTextsAfterReload,
    reopened,
    reopenedSettings,
    reloadedExclusions,
    reloadedOverview,
    settingsFile,
    exclusionsFile,
  },
  rootPath,
  sourcesRoot,
  intakeRoot,
);

assert.deepStrictEqual(browser.originalTexts, native.originalTexts, "originalTexts mismatch");
assert.deepStrictEqual(browser.processedTextsBefore, native.processedTextsBefore, "processedTextsBefore mismatch");
assert.deepStrictEqual(browser.processedTextsAfter, native.processedTextsAfter, "processedTextsAfter mismatch");
assert.deepStrictEqual(browser.processedTextsAfterReload, native.processedTextsAfterReload, "processedTextsAfterReload mismatch");
assert.strictEqual(browser.settingsFile, native.settingsFile, "prepare-settings.json mismatch");
assert.deepStrictEqual(browser.reopened, native.reopened, "reopened project mismatch");
assert.deepStrictEqual(browser.reopenedSettings, native.reopenedSettings, "reopenedSettings mismatch");
assert.deepStrictEqual(browser.reloadedExclusions, native.reloadedExclusions, "reloadedExclusions mismatch");

// Two things of an export are of its place and of its time: the folder of the sources, which is
// normalised above, and the moment.
const withoutTime = (files) => ({
  ...files, "manifest.json": files["manifest.json"].replace(/"export_timestamp": "[^"]+"/, '"export_timestamp": "<TIME>"'),
});
assert.deepStrictEqual(Object.keys(browser.exported).sort(), Object.keys(native.exported).sort(), "the names in the export");
assert.deepStrictEqual(withoutTime(browser.exported), withoutTime(native.exported), "the contents of the export");

function diffPaths(actual, expected, path = "$", out = []) {
  if (Object.is(actual, expected)) return out;
  if (typeof actual !== typeof expected || actual === null || expected === null) {
    out.push({ path, actual, expected });
    return out;
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) {
      out.push({ path: `${path}.length`, actual: actual.length, expected: expected.length });
    }
    const len = Math.min(actual.length, expected.length);
    for (let i = 0; i < len; i += 1) diffPaths(actual[i], expected[i], `${path}[${i}]`, out);
    return out;
  }
  if (typeof actual === "object") {
    const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
    for (const key of [...keys].sort()) {
      diffPaths(actual[key], expected[key], `${path}.${key}`, out);
    }
    return out;
  }
  out.push({ path, actual, expected });
  return out;
}

const floatDiffs = [];
function assertExactOrFloat(actual, expected, label) {
  for (const diff of diffPaths(actual, expected, label)) {
    if (
      typeof diff.actual === "number" &&
      typeof diff.expected === "number" &&
      !(Number.isInteger(diff.actual) && Number.isInteger(diff.expected))
    ) {
      const scaled = Math.abs(diff.actual - diff.expected) / Math.max(1, Math.abs(diff.actual), Math.abs(diff.expected));
      assert.ok(scaled <= 1e-12, `Numeric diff too large at ${diff.path}: ${diff.actual} vs ${diff.expected}`);
      floatDiffs.push({ ...diff, scaled });
    } else {
      assert.fail(`Mismatch at ${diff.path}: actual=${JSON.stringify(diff.actual)} expected=${JSON.stringify(diff.expected)}`);
    }
  }
}

assertExactOrFloat(browser.reloadedOverview, native.reloadedOverview, "reloadedOverview");
assertExactOrFloat(browser.responses, native.responses, "responses");

assert.equal(browser.reopened.projectVersion, 3, "project should upgrade to version 3 after first exclusion");
assert.ok(browser.reloadedExclusions.digest, "exclusion digest should persist after reload");
assert.equal(browser.reopenedSettings.lowercase, true, "lowercase rule should persist after reload");

// Verify the raw exclusions JSON agrees with native (normalised for paths).
assert.deepStrictEqual(
  JSON.parse(browser.exclusionsFile),
  JSON.parse(native.exclusionsFile),
  "prepare-exclusions.json mismatch",
);

console.log(
  JSON.stringify({
    ok: true,
    commandsCompared: Object.keys(browser.responses).length,
    exportedFilesCompared: Object.keys(browser.exported).length,
    textsCompared: Object.keys(browser.processedTextsAfter).length,
    projectVersionAfterExclusion: browser.reopened.projectVersion,
    floatDifferences: floatDiffs.length,
    maxScaledFloatDifference: floatDiffs.reduce((m, d) => Math.max(m, d.scaled), 0),
    overview: {
      documents: browser.responses.build_analysis_corpus_command.documentCount,
      tokens: browser.responses.build_analysis_corpus_command.totalTokens,
      types: browser.responses.build_analysis_corpus_command.uniqueTypes,
    },
  }),
);
