"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { parseReleaseMatrixAssets } = require("./compose-release-body.cjs");

const workflow = fs.readFileSync(
  path.join(__dirname, "../.github/workflows/release.yml"),
  "utf8",
);

test("release matrix describes all four verified installers", () => {
  assert.deepEqual(
    parseReleaseMatrixAssets(workflow).map(({ platform, installer }) => [
      platform,
      installer,
    ]),
    [
      ["macOS Apple silicon", ".dmg"],
      ["macOS Intel", ".dmg"],
      ["Windows x64", ".exe"],
      ["Linux x86_64", ".deb"],
    ],
  );
});

test("release matrix rejects drift in runner, OCR triplet and target metadata", () => {
  for (const [from, to] of [
    ["platform: macos-15-intel", "platform: macos-15"],
    ["ocr-triplet: x64-osx", "ocr-triplet: arm64-osx"],
    ["rust-targets: x86_64-apple-darwin", "rust-targets: aarch64-apple-darwin"],
    ["pdfium_platform: macos-x64", "pdfium_platform: macos-arm64"],
    ["args: --bundles nsis", "args: --bundles deb"],
  ]) {
    assert.ok(workflow.includes(from), from);
    assert.throws(
      () => parseReleaseMatrixAssets(workflow.replace(from, to)),
      /drifted from expected target metadata/,
    );
  }
});

test("release matrix rejects missing triplets and duplicated labels", () => {
  assert.throws(
    () => parseReleaseMatrixAssets(workflow.replace(/^[ \t]+ocr-triplet: x64-osx\r?\n/m, "")),
    /structured matrix entry count/,
  );
  assert.throws(
    () => parseReleaseMatrixAssets(workflow.replace("label: macOS Intel DMG", "label: Windows NSIS")),
    /drifted|Duplicate release matrix label/,
  );
});
