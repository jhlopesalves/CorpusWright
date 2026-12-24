"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");

/** Distinguish a stale source witness from corrupt publication evidence. */
function createWitnessFreshness({ development = false, warn = console.warn } = {}) {
  const notices = [];

  function stale(message) {
    if (!development) assert.fail(message);
    notices.push(message);
    warn(`Witness freshness: ${message}`);
  }

  function compare(actual, expected, label) {
    // A malformed provenance record is an error in both modes.
    assert.match(expected, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/, `${label}: invalid recorded digest`);
    assert.match(actual, expected.length === 40 ? /^[a-f0-9]{40}$/ : /^[a-f0-9]{64}$/,
      `${label}: invalid current digest`);
    if (actual !== expected) {
      stale(`${label}: recorded ${expected}, current ${actual}; regenerate or review the witness before publication.`);
    }
  }

  function tree(root, directory, expected, label) {
    try {
      execFileSync("git", ["diff", "--quiet", "--", directory], { cwd: root });
    } catch (error) {
      // Exit 1 means a working-tree difference; command errors still fail.
      if (error.status !== 1) throw error;
      stale(`${label}: unstaged source changes; review the witness before publication.`);
    }
    const actual = execFileSync("git", ["write-tree", `--prefix=${directory}/`],
      { cwd: root, encoding: "utf8" }).trim();
    compare(actual, expected, label);
  }

  return { compare, tree, notices };
}

module.exports = { createWitnessFreshness };
