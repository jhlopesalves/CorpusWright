import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

const [binding, wasm, packagePath, cachePath] = process.argv.slice(2);
const { default: init, BrowserWorkspace } = await import(pathToFileURL(binding).href);
const { createDefaultCleaningConfig } = await import("../../../apps/desktop/src/features/prepare/cleaning/config.ts");
await init({ module_or_path: await readFile(wasm) });
const engine = new BrowserWorkspace("en");
const bytes = await readFile(packagePath);
const sha = createHash("sha256").update(bytes).digest("hex");
assert.throws(() => engine.load_package(bytes, "0".repeat(64)));
const loaded = JSON.parse(engine.load_package(bytes, sha));
assert.equal(loaded.credits.length, 2);
assert.equal(loaded.credits[0].title, "One");
const cleaningConfig = createDefaultCleaningConfig();
const time = "1970-01-01T00:00:00Z";
const overview = JSON.parse(engine.command("build_analysis_corpus_command", JSON.stringify({
  request: { indices: null, corpusVersion: 1, buildSignature: sha, cleaningConfig },
}), time));
assert.equal(overview.totalTokens, 12);
assert.equal(overview.totalTypes, 9);
const raw = gunzipSync(await readFile(cachePath));
const damaged = JSON.parse(raw);
damaged.manifest.corpus.documents[0].processed_hash_sha256 = "0".repeat(64);
assert.throws(() => engine.attach_annotation(Buffer.from(JSON.stringify(damaged))));
const attached = JSON.parse(engine.attach_annotation(raw));
assert.equal(attached.annotationAvailable, true);
const lemmas = JSON.parse(engine.command("query_annotated_frequency_command", JSON.stringify({
  corpusVersion: 1, cleaningConfig,
  query: { selection: { allDocuments: true, ids: [], excludedIds: [] }, mode: "lemmaPos", offset: 0, limit: 20 },
}), time));
assert.equal(lemmas.cache.state, "ready");
assert.equal(lemmas.lexRows.find(row => row.lemma === "open" && row.upos === "VERB").raw, 2);
// One text per group is too few to call a part of speech key, but not to count it.
const group = ids => ({ allDocuments: false, ids, excludedIds: [] });
const comparison = { a: group([0]), b: group([1]) };
const parts = JSON.parse(engine.command("query_keyness_parts_command", JSON.stringify({ corpusVersion: 1, cleaningConfig, query: comparison }), time));
assert.equal(parts.rows.reduce((sum, row) => sum + row.a + row.b, 0), parts.a.tokens + parts.b.tokens);
assert.ok(Math.abs(parts.rows.reduce((sum, row) => sum + row.difference, 0)) < 1e-6);
assert.ok(parts.rows.every(row => !row.isKey));
const verb = JSON.parse(engine.command("query_keyness_part_command", JSON.stringify({ corpusVersion: 1, cleaningConfig, query: { comparison, upos: "VERB" } }), time));
assert.equal(verb.upos, "VERB");
engine.free();
console.log("Portable annotation: package checksum, text attribution, corpus identity and real model lemma verified.");
