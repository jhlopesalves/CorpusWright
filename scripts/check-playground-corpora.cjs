#!/usr/bin/env node
"use strict";

// Checks the playground corpora's rights records: every corpus has its licence
// notice, every text its credit line, held texts say why, the excluded texts
// stay out, and nothing claims to be published under the MIT licence.

const fs = require("node:fs");
const path = require("node:path");
const {
  CATALOGUE_PATH,
  CORPORA_DIR,
  EXCLUDED_COLUMNS,
  FICTION_RIGHTS_PATH,
  TEXT_COLUMNS,
  parseCsv,
  readCsvRecords,
} = require("./playground-corpora.cjs");

const CORPUS_STATUSES = new Set(["ready", "held", "awaiting-files", "excluded"]);
const TEXT_STATUSES = new Set(["ready", "held"]);

function headerOf(filePath) {
  const [header] = parseCsv(fs.readFileSync(filePath, "utf8"));
  return header || [];
}

function checkCorpora(catalogue, readTexts, fileExists, fictionRights, excluded) {
  const violations = [];
  const ids = new Set();
  const publishedFiles = new Map();

  for (const corpus of catalogue.corpora) {
    const where = `corpus ${corpus.id}`;
    if (ids.has(corpus.id)) violations.push(`${where}: duplicate id`);
    ids.add(corpus.id);
    if (!CORPUS_STATUSES.has(corpus.status)) violations.push(`${where}: unknown status ${corpus.status}`);
    if (corpus.status !== "ready" && !corpus.holdReason) {
      violations.push(`${where}: status ${corpus.status} needs a holdReason`);
    }
    if (!corpus.licence?.name) violations.push(`${where}: no licence name`);
    if (/\bMIT\b/.test(corpus.licence?.name || "")) {
      violations.push(`${where}: a corpus licence must not be MIT`);
    }
    if (corpus.nonCommercial && !corpus.nonCommercialNote && corpus.status !== "excluded") {
      violations.push(`${where}: non-commercial corpus needs a nonCommercialNote`);
    }
    if (corpus.status === "excluded") {
      if (fileExists(`${corpus.id}/texts.csv`)) {
        violations.push(`${where}: an excluded corpus must have no texts.csv`);
      }
      continue;
    }

    const notice = `${corpus.id}/NOTICE.txt`;
    if (!fileExists(notice)) {
      violations.push(`${where}: missing ${notice}`);
    }
    for (const required of corpus.requiredFiles || []) {
      if (corpus.status === "ready" && !fileExists(required)) {
        violations.push(`${where}: ready, but ${required} is missing`);
      }
    }
    if (corpus.status === "awaiting-files" && !fileExists(`${corpus.id}/SLOT.txt`)) {
      violations.push(`${where}: awaiting files, but ${corpus.id}/SLOT.txt is missing`);
    }

    const texts = readTexts(corpus.id);
    if (!texts) {
      violations.push(`${where}: missing ${corpus.id}/texts.csv`);
      continue;
    }
    if (texts.header.join(",") !== TEXT_COLUMNS.join(",")) {
      violations.push(`${where}: texts.csv columns differ from ${TEXT_COLUMNS.join(",")}`);
    }
    if (corpus.status === "ready" && texts.records.filter((r) => r.status === "ready").length === 0) {
      violations.push(`${where}: ready, but no text is ready`);
    }
    if (corpus.status === "awaiting-files" && texts.records.length > 0) {
      violations.push(`${where}: awaiting files, but texts.csv has rows`);
    }

    for (const record of texts.records) {
      const at = `${corpus.id}/${record.file}`;
      if (publishedFiles.has(at)) violations.push(`${at}: listed twice`);
      publishedFiles.set(at, record);
      if (!TEXT_STATUSES.has(record.status)) violations.push(`${at}: unknown status ${record.status}`);
      if (!corpus.sections[record.section] && corpus.status !== "awaiting-files") {
        violations.push(`${at}: section ${record.section} is not in the catalogue`);
      }
      if (!record.credit.trim()) violations.push(`${at}: no credit line`);
      if (/\{\w+\}/.test(record.credit)) violations.push(`${at}: credit line has an unfilled field`);
      if (!record.licence.trim()) violations.push(`${at}: no licence`);
      if (/\bMIT\b/.test(record.licence)) violations.push(`${at}: a text licence must not be MIT`);
      if (record.status === "held" && !record.hold_reason.trim()) {
        violations.push(`${at}: held without a reason`);
      }
      if (record.status === "ready" && record.hold_reason.trim()) {
        violations.push(`${at}: ready, but has a hold reason`);
      }
      if (record.available_from && !/^\d{4}-\d{2}-\d{2}$/.test(record.available_from)) {
        violations.push(`${at}: available_from must be YYYY-MM-DD`);
      }
    }
  }

  // Every AMALGUM fiction text that is not free in Brazil stays out.
  for (const right of fictionRights) {
    const free = /^yes\b/.test(right.free_in_brazil_1_jan_2027);
    const listed = publishedFiles.has(`amalgum/${right.file}`);
    const left = excluded.some((row) => row.file === right.file && /AMALGUM/.test(row.corpus));
    if (!free && listed) violations.push(`amalgum/${right.file}: not free in Brazil, but listed`);
    if (!free && !left) violations.push(`amalgum/${right.file}: not free in Brazil, but not in excluded.csv`);
  }
  const idByName = new Map(catalogue.corpora.map((corpus) => [corpus.name, corpus.id]));
  for (const row of excluded) {
    if (!row.reason.trim()) violations.push(`excluded ${row.file}: no reason`);
    if (!idByName.has(row.corpus)) violations.push(`excluded ${row.file}: unknown corpus ${row.corpus}`);
    const at = `${idByName.get(row.corpus)}/${row.file}`;
    if (publishedFiles.has(at)) violations.push(`${at}: both listed and excluded`);
  }
  return violations;
}

function summary(catalogue, readTexts) {
  const lines = [];
  for (const corpus of catalogue.corpora) {
    if (corpus.status === "excluded") {
      lines.push(`${corpus.id}: excluded`);
      continue;
    }
    const records = readTexts(corpus.id)?.records || [];
    const ready = records.filter((r) => r.status === "ready").length;
    const publishable = corpus.status === "ready" ? ready : 0;
    lines.push(
      `${corpus.id}: ${corpus.status}, ${records.length} texts, ${ready} ready, ${records.length - ready} held, ${publishable} publishable`,
    );
  }
  return lines;
}

function main() {
  const catalogue = JSON.parse(fs.readFileSync(CATALOGUE_PATH, "utf8"));
  const fileExists = (relative) => fs.existsSync(path.join(CORPORA_DIR, relative));
  const readTexts = (id) => {
    const filePath = path.join(CORPORA_DIR, id, "texts.csv");
    if (!fs.existsSync(filePath)) return null;
    return { header: headerOf(filePath), records: readCsvRecords(filePath) };
  };
  const excludedPath = path.join(CORPORA_DIR, "excluded.csv");
  const violations = [];
  if (headerOf(excludedPath).join(",") !== EXCLUDED_COLUMNS.join(",")) {
    violations.push(`excluded.csv columns differ from ${EXCLUDED_COLUMNS.join(",")}`);
  }
  violations.push(
    ...checkCorpora(
      catalogue,
      readTexts,
      fileExists,
      readCsvRecords(FICTION_RIGHTS_PATH),
      readCsvRecords(excludedPath),
    ),
  );
  if (violations.length > 0) {
    console.error("Playground corpora check failed:");
    for (const violation of violations) console.error(`  - ${violation}`);
    process.exit(1);
  }
  console.log("Playground corpora check passed:");
  for (const line of summary(catalogue, readTexts)) console.log(`  ${line}`);
}

if (require.main === module) main();

module.exports = { checkCorpora };
