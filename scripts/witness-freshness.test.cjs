"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createWitnessFreshness } = require("./witness-freshness.cjs");

const recorded = "a".repeat(40);
const current = "b".repeat(40);
const label = "Analytical figures: core tree";

test("publication validation fails closed when a source witness is stale", () => {
  const freshness = createWitnessFreshness();
  freshness.compare(recorded, recorded, label);
  assert.throws(() => freshness.compare(current, recorded, label), /regenerate or review/);
});

test("development reports each stale source without bypassing malformed digests", () => {
  const warnings = [];
  const freshness = createWitnessFreshness({ development: true, warn: value => warnings.push(value) });
  freshness.compare(recorded, recorded, label);
  assert.equal(warnings.length, 0);
  freshness.compare(current, recorded, label);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], new RegExp(recorded));
  assert.match(warnings[0], new RegExp(current));
  assert.equal(freshness.notices.length, 1);
  assert.throws(() => freshness.compare(current, "missing", label), /invalid recorded digest/);
  assert.throws(() => freshness.compare("missing", recorded, label), /invalid current digest/);
});

test("tree validation detects staged and unstaged source changes", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { execFileSync } = require("node:child_process");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "witness-freshness-"));
  const git = (...args) => execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  try {
    git("init", "--quiet");
    fs.mkdirSync(path.join(directory, "core"));
    const source = path.join(directory, "core", "source.rs");
    fs.writeFileSync(source, "first");
    git("add", "core");
    const expected = git("write-tree", "--prefix=core/");
    const strict = createWitnessFreshness();
    strict.tree(directory, "core", expected, label);
    fs.writeFileSync(source, "second");
    assert.throws(() => strict.tree(directory, "core", expected, label), /unstaged source changes/);
    const dev = createWitnessFreshness({ development: true, warn: () => {} });
    dev.tree(directory, "core", expected, label);
    assert.equal(dev.notices.length, 1);
    git("add", "core");
    assert.throws(() => strict.tree(directory, "core", expected, label), /regenerate or review/);
    dev.tree(directory, "core", expected, label);
    assert.equal(dev.notices.length, 2);
    assert.throws(() => dev.tree(directory, "missing", expected, label));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
