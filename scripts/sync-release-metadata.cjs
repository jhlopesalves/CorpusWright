#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const REPOSITORY_URL = "https://github.com/jhlopesalves/CorpusWright";
const WEBSITE = "website/build.mjs";
const WEBSITE_URL = "https://jhlopesalves.com/CorpusWright/";
const DOWNLOAD_PLATFORMS = [
  { id: "macos-arm64", suffix: "_aarch64.dmg" },
  { id: "macos-x64", suffix: "_x64.dmg" },
  { id: "windows-x64", suffix: "_x64-setup.exe" },
  { id: "linux-x64", suffix: "_amd64.deb" },
];

function rootPath(relativePath) {
  return path.join(ROOT, relativePath);
}

function readText(relativePath) {
  return fs.readFileSync(rootPath(relativePath), "utf-8");
}

function readJson(relativePath) {
  return JSON.parse(readText(relativePath));
}

function detectNewline(text) {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function preserveNewline(original, next) {
  return next.replace(/\r?\n/g, detectNewline(original));
}

function stringifyJsonLike(original, value) {
  return preserveNewline(original, `${JSON.stringify(value, null, 2)}\n`);
}

function versionPattern() {
  return /^\d+\.\d+\.\d+-(?:alpha|beta)\.\d+$/;
}

function validateMetadata(metadata) {
  if (!versionPattern().test(metadata.version || "")) {
    throw new Error(
      `release-metadata.json version "${metadata.version}" must match X.Y.Z-alpha.N or X.Y.Z-beta.N`
    );
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(metadata.dateReleased || "")) {
    throw new Error(
      `release-metadata.json dateReleased "${metadata.dateReleased}" must match YYYY-MM-DD`
    );
  }

}

function getReleaseMetadata() {
  const metadata = readJson("release-metadata.json");
  validateMetadata(metadata);
  return metadata;
}

function releaseTag(metadata) {
  return `v${metadata.version}`;
}

function downloadAssetName(tag, platform) {
  return `CorpusWright_${tag.slice(1)}${platform.suffix}`;
}

function downloadAssetUrl(tag, name) {
  return `${REPOSITORY_URL}/releases/download/${tag}/${name}`;
}

function validatePublishedDownloads(downloads) {
  if (!downloads || !/^v/.test(downloads.tag) || !versionPattern().test(downloads.tag.slice(1))) {
    throw new Error("Published downloads must identify a valid release tag");
  }
  if (!downloads.assets || typeof downloads.assets !== "object" || Array.isArray(downloads.assets)) {
    throw new Error("Published downloads must include an asset map");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(downloads.date || "")) {
    throw new Error("Published downloads must include the date of the release");
  }
  for (const [id, name] of Object.entries(downloads.assets)) {
    if (!(downloads.sizes?.[id] > 0)) throw new Error(`Published downloads must include the size of ${name}`);
    const platform = DOWNLOAD_PLATFORMS.find(item => item.id === id);
    if (!platform || name !== downloadAssetName(downloads.tag, platform)) {
      throw new Error(`Unexpected published asset for ${id}: ${name}`);
    }
  }
}

// Refresh only after publication. The source version may already describe the next draft.
function fetchPublishedDownloads(tag) {
  if (!/^v/.test(tag) || !versionPattern().test(tag.slice(1))) {
    throw new Error(`Invalid release tag: ${tag}`);
  }
  const release = JSON.parse(execFileSync("gh", [
    "api", `repos/jhlopesalves/CorpusWright/releases/tags/${tag}`,
  ], { encoding: "utf8" }));
  if (release.tag_name !== tag || release.draft || !release.published_at) {
    throw new Error(`${tag} is not a published release`);
  }
  const assets = {};
  const sizes = {};
  for (const platform of DOWNLOAD_PLATFORMS) {
    const name = downloadAssetName(tag, platform);
    const asset = release.assets.find(item => item.name === name);
    if (!asset) continue;
    if (asset.state !== "uploaded" || asset.size <= 0 || asset.browser_download_url !== downloadAssetUrl(tag, name)) {
      throw new Error(`Asset ${name} is not ready for download`);
    }
    assets[platform.id] = name;
    sizes[platform.id] = asset.size;
  }
  return { tag, date: release.published_at.slice(0, 10), assets, sizes };
}

/** "alpha" or "beta". */
function releaseStage(metadata) {
  return metadata.version.match(/-(alpha|beta)\.\d+$/)[1];
}

function buildCitationCff(metadata) {
  return `cff-version: 1.2.0
message: "If you use CorpusWright in your research or teaching, please cite it as below."
title: CorpusWright
abstract: >-
  A desktop corpus-linguistics workbench with a Rust core for preparing,
  inspecting and analysing text corpora. Corpus data is processed locally.
  Cleaned-corpus exports include preparation settings and file checksums.
type: software
authors:
  - family-names: Lopes
    given-names: Jhonatan H.
    orcid: "https://orcid.org/0009-0008-4914-0262"
repository-code: "${REPOSITORY_URL}"
url: "${WEBSITE_URL}"
version: ${metadata.version}
date-released: "${metadata.dateReleased}"
license: MIT
keywords:
  - corpus linguistics
  - text processing
  - concordance
  - KWIC
  - reproducibility
  - Rust
`;
}

function replaceOrThrow(content, pattern, replacement, relativePath, label) {
  if (!pattern.test(content)) {
    throw new Error(`Could not find ${label} in ${relativePath}`);
  }
  return content.replace(pattern, () => replacement);
}

function createWriter(options) {
  const changed = [];
  const check = Boolean(options.check);
  const quiet = Boolean(options.quiet);

  return {
    write(relativePath, next) {
      const absolutePath = rootPath(relativePath);
      const current = fs.existsSync(absolutePath)
        ? fs.readFileSync(absolutePath, "utf-8")
        : null;

      if (current === next) {
        return;
      }

      changed.push(relativePath);
      if (!check) {
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        fs.writeFileSync(absolutePath, next, "utf-8");
      }
    },

    finish() {
      if (!quiet) {
        if (changed.length === 0) {
          console.log("Release metadata is already in sync.");
        } else {
          const verb = check ? "Would update" : "Updated";
          for (const relativePath of changed) {
            console.log(`${verb} ${relativePath}`);
          }
        }
      }
      return changed;
    },
  };
}

function syncJson(writer, relativePath, update) {
  const original = readText(relativePath);
  const value = JSON.parse(original);
  update(value);
  writer.write(relativePath, stringifyJsonLike(original, value));
}

function syncText(writer, relativePath, update) {
  const original = readText(relativePath);
  const next = preserveNewline(original, update(original));
  writer.write(relativePath, next);
}

function syncCargoLock(writer, metadata) {
  syncText(writer, "Cargo.lock", (content) => {
    let found = false;
    const blocks = content.split(/(?=^\[\[package\]\]$)/m);
    const next = blocks
      .map((block) => {
        if (!/^name = "corpuswright-desktop"$/m.test(block)) {
          return block;
        }
        found = true;
        return replaceOrThrow(
          block,
          /^version = "[^"]+"$/m,
          `version = "${metadata.version}"`,
          "Cargo.lock",
          "corpuswright-desktop version"
        );
      })
      .join("");

    if (!found) {
      throw new Error("Could not find corpuswright-desktop package in Cargo.lock");
    }
    return next;
  });
}

function syncReadme(writer, metadata) {
  syncText(writer, "README.md", (content) =>
    replaceOrThrow(
      content,
      /^CorpusWright is in public (?:alpha|beta)\./m,
      `CorpusWright is in public ${releaseStage(metadata)}.`,
      "README.md",
      "release stage"
    )
  );
}

/** The site is built again, because its pages give the version, the date and the packages. */
function buildWebsite() {
  if (!fs.existsSync(rootPath("apps/desktop/node_modules/katex"))) {
    throw new Error("The website needs the packages of apps/desktop. Run npm ci there first.");
  }
  execFileSync(process.execPath, [rootPath(WEBSITE), rootPath("docs"), "--release"], { stdio: "inherit" });
}

function syncReleaseMetadata(options = {}) {
  const metadata = getReleaseMetadata();
  const writer = createWriter(options);
  if (options.refreshDownloads) {
    metadata.publishedDownloads = fetchPublishedDownloads(options.downloadTag || releaseTag(metadata));
    writer.write("release-metadata.json", stringifyJsonLike(readText("release-metadata.json"), metadata));
  }
  validatePublishedDownloads(metadata.publishedDownloads);

  syncJson(writer, "apps/desktop/src-tauri/tauri.conf.json", (value) => {
    value.version = metadata.version;
  });
  syncText(writer, "apps/desktop/src-tauri/Cargo.toml", (content) =>
    replaceOrThrow(
      content,
      /^version\s*=\s*"[^"]+"/m,
      `version = "${metadata.version}"`,
      "apps/desktop/src-tauri/Cargo.toml",
      "package version"
    )
  );
  syncJson(writer, "apps/desktop/package.json", (value) => {
    value.version = metadata.version;
  });
  syncJson(writer, "apps/desktop/package-lock.json", (value) => {
    value.version = metadata.version;
    value.packages[""].version = metadata.version;
  });
  syncCargoLock(writer, metadata);
  const cffOriginal = fs.existsSync(rootPath("CITATION.cff"))
    ? readText("CITATION.cff")
    : "\n";
  writer.write(
    "CITATION.cff",
    preserveNewline(cffOriginal, buildCitationCff(metadata))
  );

  syncReadme(writer, metadata);
  const changed = writer.finish();
  if (!options.check) buildWebsite();
  return changed;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && (args[0] !== "--published-downloads" || args.length > 2)) {
    throw new Error("Usage: node scripts/sync-release-metadata.cjs [--published-downloads [tag]]");
  }
  syncReleaseMetadata({ refreshDownloads: args.length > 0, downloadTag: args[1] });
}

module.exports = {
  ROOT,
  buildCitationCff,
  getReleaseMetadata,
  releaseStage,
  releaseTag,
  syncReleaseMetadata,
  versionPattern,
};
