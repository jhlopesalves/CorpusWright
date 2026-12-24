#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

const {
  ROOT,
  getReleaseMetadata,
  syncReleaseMetadata,
  versionPattern,
} = require("./sync-release-metadata.cjs");

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), "utf-8"));
}

function readText(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf-8");
}

function extractCargoVersion(relativePath) {
  const match = readText(relativePath).match(/^version\s*=\s*"([^"]+)"/m);
  return match ? match[1] : null;
}

function extractDesktopLockVersion() {
  const cargoLock = readText("Cargo.lock");
  const packageBlocks = cargoLock.split(/\[\[package\]\]/);
  for (const block of packageBlocks) {
    const nameMatch = block.match(/^\s*name\s*=\s*"([^"]+)"/m);
    if (nameMatch && nameMatch[1] === "corpuswright-desktop") {
      const versionMatch = block.match(/^\s*version\s*=\s*"([^"]+)"/m);
      return versionMatch ? versionMatch[1] : null;
    }
  }
  return null;
}

function reportSource(label, actual, expected) {
  if (actual === expected) {
    console.log(`  OK  ${label}  =>  "${actual}"`);
    return true;
  }

  if (actual === null || actual === undefined) {
    console.error(`MISMATCH: ${label} - could not extract version`);
  } else {
    console.error(
      `MISMATCH: ${label} has version "${actual}", expected "${expected}"`
    );
  }
  return false;
}

/** The README and the workflow name no version, because nothing would keep it up to date. */
function checkNoLiveVersionCopy() {
  let ok = true;
  for (const relativePath of ["README.md", ".github/workflows/release.yml"]) {
    const text = readText(relativePath);
    const matches = [...text.matchAll(/\bv?\d+\.\d+\.\d+-(?:alpha|beta)\.\d+\b|\b(?:alpha|beta)\.\d+\b/gi)];
    if (matches.length === 0) console.log(`  OK  ${relativePath} has no hard-coded version`);
    for (const match of matches) {
      ok = false;
      const line = text.slice(0, match.index).split(/\r?\n/).length;
      console.error(`MISMATCH: ${relativePath}:${line} hard-codes "${match[0]}"`);
    }
  }
  return ok;
}

function extractReleaseMetadataKeys(workflowText) {
  const keys = new Set();
  const patterns = [
    /require\(\s*['"][^'"]*release-metadata\.json['"]\s*\)\.([A-Za-z_$][\w$]*)/g,
    /require\(\s*['"][^'"]*release-metadata\.json['"]\s*\)\[\s*['"]([^'"]+)['"]\s*\]/g,
    /JSON\.parse\([^)]*release-metadata\.json[^)]*\)\.([A-Za-z_$][\w$]*)/g,
  ];
  for (const pattern of patterns) {
    for (const match of workflowText.matchAll(pattern)) {
      keys.add(match[1]);
    }
  }
  const destructuringPattern =
    /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\(\s*['"][^'"]*release-metadata\.json['"]\s*\)/g;
  for (const match of workflowText.matchAll(destructuringPattern)) {
    for (const part of match[1].split(",")) {
      const cleaned = part.trim().split(/[:=]/)[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) {
        keys.add(cleaned);
      }
    }
  }
  return [...keys].sort();
}

function checkReleaseWorkflowMetadataKeys(
  metadata,
  workflowText = readText(".github/workflows/release.yml")
) {
  const keys = extractReleaseMetadataKeys(workflowText);
  if (
    keys.length === 0 &&
    /(?:require|readFileSync)\([^)]*release-metadata\.json/.test(workflowText)
  ) {
    console.error(
      "MISMATCH: .github/workflows/release.yml reads release-metadata.json using an unrecognised pattern"
    );
    return false;
  }

  let ok = true;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(metadata, key) && metadata[key] !== undefined) {
      console.log(`  OK  .github/workflows/release.yml reads declared metadata key "${key}"`);
    } else {
      console.error(
        `MISMATCH: .github/workflows/release.yml reads undeclared release-metadata.json key "${key}"`
      );
      ok = false;
    }
  }
  return ok;
}

let metadata;
try {
  metadata = getReleaseMetadata();
} catch (error) {
  console.error(`FATAL: invalid release-metadata.json: ${error.message}`);
  process.exit(1);
}
const expected = metadata.version;

if (!versionPattern().test(expected)) {
  console.error(
    `FATAL: release-metadata.json version "${expected}" does not match X.Y.Z-alpha.N or X.Y.Z-beta.N.`
  );
  process.exit(1);
}

let allOk = true;

const tauriConf = readJson("apps/desktop/src-tauri/tauri.conf.json");
const packageJson = readJson("apps/desktop/package.json");
const packageLock = readJson("apps/desktop/package-lock.json");

allOk =
  reportSource("release-metadata.json", expected, expected) && allOk;
allOk =
  reportSource("apps/desktop/src-tauri/tauri.conf.json", tauriConf.version, expected) &&
  allOk;
allOk =
  reportSource(
    "apps/desktop/src-tauri/Cargo.toml",
    extractCargoVersion("apps/desktop/src-tauri/Cargo.toml"),
    expected
  ) && allOk;
allOk =
  reportSource("apps/desktop/package.json", packageJson.version, expected) &&
  allOk;
allOk =
  reportSource("apps/desktop/package-lock.json", packageLock.version, expected) &&
  allOk;
allOk =
  reportSource(
    'apps/desktop/package-lock.json packages[""]',
    packageLock.packages && packageLock.packages[""]
      ? packageLock.packages[""].version
      : null,
    expected
  ) && allOk;
allOk = reportSource("Cargo.lock", extractDesktopLockVersion(), expected) && allOk;

const staleFiles = syncReleaseMetadata({ check: true, quiet: true });
if (staleFiles.length > 0) {
  allOk = false;
  console.error("\nGenerated release metadata outputs are stale:");
  for (const relativePath of staleFiles) {
    console.error(`  - ${relativePath}`);
  }
  console.error("\nRun: node scripts/sync-release-metadata.cjs");
}

allOk = checkNoLiveVersionCopy() && allOk;
allOk = checkReleaseWorkflowMetadataKeys(metadata) && allOk;
if (!allOk) {
  console.error("\nRelease consistency check FAILED.");
  process.exit(1);
}

console.log("\nAll release metadata references are consistent.");
