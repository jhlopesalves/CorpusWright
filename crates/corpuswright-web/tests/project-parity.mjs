// Compares native (std::fs) and WebAssembly (MemoryFs) project workflows byte by byte.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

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

const paths = fixtureFiles.map((file) => `${sourcesRoot}/${file.relativePath}`);
const seedSources = () => fixtureFiles.forEach((file, index) => ws.seed_file(paths[index], new Uint8Array(file.bytes)));
seedSources();
responses.fast_import_project_source_files_command = call(ws, "fast_import_project_source_files_command", { rootPath, paths });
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
const readAll = (engine, cfg, processed) => {
  const out = {};
  for (let i = 0; i < fixtureFiles.length; i += 1) {
    out[fixtureFiles[i].relativePath] = engine.read_document_text(paths[i], JSON.stringify(cfg), processed);
  }
  return out;
};

const originalTexts = readAll(ws, defaultCfg, false);
const processedTextsBefore = readAll(ws, defaultCfg, true);

// Simulate full browser reload: keep ONLY dirty persisted project files.
const persisted = new Map();
for (const entry of JSON.parse(ws.take_dirty_paths())) {
  if (entry.exists) persisted.set(entry.path, ws.read_file(entry.path));
}

ws.clear_fs();
for (const [p, bytes] of persisted.entries()) {
  ws.seed_file(p, bytes);
}
seedSources();

const reopened = call(ws, "open_corpus_project_command", { path: rootPath });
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
    responses,
    originalTexts,
    processedTextsBefore,
    reopened,
  },
  rootPath,
  sourcesRoot,
  intakeRoot,
);

assert.deepStrictEqual(browser.originalTexts, native.originalTexts, "originalTexts mismatch");
assert.deepStrictEqual(browser.processedTextsBefore, native.processedTextsBefore, "processedTextsBefore mismatch");
assert.deepStrictEqual(browser.reopened, native.reopened, "reopened project mismatch");
assert.deepStrictEqual(browser.responses, native.responses, "responses mismatch");

console.log(
  JSON.stringify({
    ok: true,
    commandsCompared: Object.keys(browser.responses).length,
  }),
);
