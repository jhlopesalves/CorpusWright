#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { ROOT, getReleaseMetadata, releaseStage } = require("./sync-release-metadata.cjs");

const DOCUMENTATION_URL = "https://jhlopesalves.com/CorpusWright/";
const METHODS_URL = "https://jhlopesalves.com/CorpusWright/concepts/overview.html";

const EXPECTED_MATRIX = new Map([
  [
    "Windows NSIS",
    {
      runner: "windows-latest",
      ocrTriplet: "x64-windows-static",
      rustTargets: "x86_64-pc-windows-msvc",
      pdfiumPlatform: "windows-x64",
      args: "--bundles nsis",
      order: 2,
      platform: "Windows x64",
      installer: ".exe",
      signing: "Unsigned",
    },
  ],
  [
    "macOS Intel DMG",
    {
      runner: "macos-15-intel",
      ocrTriplet: "x64-osx",
      rustTargets: "x86_64-apple-darwin",
      pdfiumPlatform: "macos-x64",
      args: "--target x86_64-apple-darwin --bundles dmg",
      order: 1,
      platform: "macOS Intel",
      installer: ".dmg",
      signing: "Ad hoc signed, not notarised",
    },
  ],
  [
    "macOS Apple Silicon DMG",
    {
      runner: "macos-15",
      ocrTriplet: "arm64-osx",
      rustTargets: "aarch64-apple-darwin",
      pdfiumPlatform: "macos-arm64",
      args: "--target aarch64-apple-darwin --bundles dmg",
      order: 0,
      platform: "macOS Apple silicon",
      installer: ".dmg",
      signing: "Ad hoc signed, not notarised",
    },
  ],
  [
    "Linux x86_64 Debian",
    {
      runner: "ubuntu-22.04",
      ocrTriplet: "x64-linux",
      rustTargets: "x86_64-unknown-linux-gnu",
      pdfiumPlatform: "linux-x64",
      args: "--bundles deb",
      order: 3,
      platform: "Linux x86_64",
      installer: ".deb",
      signing: "Unsigned",
    },
  ],
]);

function readWorkflow(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

function parseReleaseMatrixAssets(workflowText = readWorkflow(".github/workflows/release.yml")) {
  const labelMatches = [...workflowText.matchAll(/^\s*-\s+label:\s*(.+?)\s*$/gm)];
  if (labelMatches.length !== EXPECTED_MATRIX.size) {
    throw new Error(
      `.github/workflows/release.yml matrix label count is ${labelMatches.length}, expected ${EXPECTED_MATRIX.size}`,
    );
  }

  const blockPattern =
    /^\s*-\s+label:\s*(?<label>[^\r\n]+)\r?\n\s+platform:\s*(?<runner>[^\r\n]+)\r?\n\s+ocr-triplet:\s*(?<ocrTriplet>[^\r\n]+)\r?\n\s+rust-targets:\s*(?<rustTargets>[^\r\n]+)\r?\n\s+pdfium_platform:\s*(?<pdfiumPlatform>[^\r\n]+)\r?\n\s+args:\s*(?<args>[^\r\n]+)\s*$/gm;
  const blocks = [...workflowText.matchAll(blockPattern)];
  if (blocks.length !== EXPECTED_MATRIX.size) {
    throw new Error(
      `.github/workflows/release.yml structured matrix entry count is ${blocks.length}, expected ${EXPECTED_MATRIX.size}`,
    );
  }

  const seen = new Set();
  const assets = [];
  for (const match of blocks) {
    const label = match.groups.label.trim();
    const runner = match.groups.runner.trim();
    const ocrTriplet = match.groups.ocrTriplet.trim();
    const rustTargets = match.groups.rustTargets.trim();
    const pdfiumPlatform = match.groups.pdfiumPlatform.trim();
    const args = match.groups.args.trim();

    if (seen.has(label)) {
      throw new Error(`Duplicate release matrix label "${label}" in .github/workflows/release.yml`);
    }
    seen.add(label);

    const expected = EXPECTED_MATRIX.get(label);
    if (!expected) {
      throw new Error(`Unexpected release matrix label "${label}" in .github/workflows/release.yml`);
    }
    if (
      runner !== expected.runner ||
      ocrTriplet !== expected.ocrTriplet ||
      rustTargets !== expected.rustTargets ||
      pdfiumPlatform !== expected.pdfiumPlatform ||
      args !== expected.args
    ) {
      throw new Error(
        `Release matrix entry "${label}" drifted from expected target metadata`,
      );
    }

    assets.push({
      label,
      order: expected.order,
      platform: expected.platform,
      installer: expected.installer,
      signing: expected.signing,
    });
  }

  if (seen.size !== EXPECTED_MATRIX.size) {
    throw new Error("Missing expected release matrix entry in .github/workflows/release.yml");
  }

  return assets.sort((a, b) => a.order - b.order);
}

function extractUbuntuVersions(workflowText) {
  return [...workflowText.matchAll(/\bubuntu-(\d+\.\d+)\b/g)].map((match) => match[1]);
}

function parseInstallTestedUbuntuVersions(
  smokeWorkflowText = readWorkflow(".github/workflows/linux-package-smoke.yml"),
  releaseWorkflowText = readWorkflow(".github/workflows/release.yml"),
) {
  const smokeVersions = extractUbuntuVersions(smokeWorkflowText);
  const releaseVersions = extractUbuntuVersions(releaseWorkflowText);
  if (smokeVersions.length === 0) {
    throw new Error(
      "Could not detect any install-tested Ubuntu runner version in .github/workflows/linux-package-smoke.yml",
    );
  }
  if (releaseVersions.length === 0) {
    throw new Error(
      "Could not detect any Ubuntu runner version in .github/workflows/release.yml",
    );
  }

  return [...new Set([...smokeVersions, ...releaseVersions])].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
}

function formatUbuntuVersionList(versions) {
  if (versions.length === 1) {
    return `Ubuntu ${versions[0]}`;
  }
  if (versions.length === 2) {
    return `Ubuntu ${versions[0]} and ${versions[1]}`;
  }
  const head = versions.slice(0, -1).join(", ");
  return `Ubuntu ${head} and ${versions[versions.length - 1]}`;
}

function composeReleaseBody(options = {}) {
  const metadata = options.metadata || getReleaseMetadata();
  const assets = parseReleaseMatrixAssets(options.releaseWorkflowText);
  const ubuntuVersions = parseInstallTestedUbuntuVersions(
    options.smokeWorkflowText,
    options.releaseWorkflowText,
  );
  const ubuntuLabel = formatUbuntuVersionList(ubuntuVersions);
  const assetRows = assets
    .map((asset) => `| ${asset.platform} | \`${asset.installer}\` | ${asset.signing} |`)
    .join("\n");

  return [
    `# CorpusWright v${metadata.version}`,
    "",
    `Public ${releaseStage(metadata)} prerelease (\`${metadata.version}\`, release date \`${metadata.dateReleased}\`).`,
    "",
    "## Change notes",
    "",
    "[CHANGE NOTES: replace this line before publishing the release.]",
    "",
    "## Installers",
    "",
    "| Platform | Installer | Signing status |",
    "| :--- | :--- | :--- |",
    assetRows,
    "",
    "The macOS builds are ad hoc signed rather than notarised, and the Windows and Linux packages are unsigned, so your system may show a warning before the first launch.",
    "",
    `On Linux (\`x86_64\`, install-tested on ${ubuntuLabel}), install the Debian package with:`,
    "",
    "```sh",
    "sudo apt install ./<file>.deb",
    "```",
    "",
    "## Documentation",
    "",
    `- Documentation site: ${DOCUMENTATION_URL}`,
    `- Methods: ${METHODS_URL}`,
    "",
  ].join("\n");
}

if (require.main === module) {
  process.stdout.write(composeReleaseBody());
}

module.exports = {
  composeReleaseBody,
  parseInstallTestedUbuntuVersions,
  parseReleaseMatrixAssets,
};
