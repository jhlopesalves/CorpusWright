#!/usr/bin/env node
"use strict";

// Lists the capitalised words in a folder of transcripts, to find names that
// were not censored before a spoken corpus is published. A capitalised word
// that opens a line is skipped, because some transcripts capitalise the first
// word. Also counts the "yyy" censoring marks in each file.
//
// Usage: node scripts/list-playground-names.cjs <folder>

const fs = require("node:fs");
const path = require("node:path");

const CAPITALISED = /(?<![\p{L}\p{N}])\p{Lu}[\p{Ll}\p{Lu}'-]*/gu;
const SPEAKER_CODE = /^\*?[A-Z]{3}:/;

function listFiles(folder) {
  const files = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files.sort();
}

function scanText(text) {
  const words = new Map();
  let censored = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(SPEAKER_CODE, "").trim();
    censored += (line.match(/\byyy\b/g) || []).length;
    let first = true;
    for (const match of line.matchAll(CAPITALISED)) {
      const atStart = first && line.slice(0, match.index).trim() === "";
      first = false;
      if (atStart) continue;
      words.set(match[0], (words.get(match[0]) || 0) + 1);
    }
  }
  return { words, censored };
}

function main(folder) {
  if (!folder || !fs.existsSync(folder)) {
    console.error("usage: node scripts/list-playground-names.cjs <folder>");
    process.exit(2);
  }
  const totals = new Map();
  for (const file of listFiles(folder)) {
    const { words, censored } = scanText(fs.readFileSync(file, "utf8"));
    console.log(`${path.relative(folder, file)}\tyyy=${censored}\tcapitalised=${words.size}`);
    for (const [word, count] of words) {
      const entry = totals.get(word) || { count: 0, files: new Set() };
      entry.count += count;
      entry.files.add(path.relative(folder, file));
      totals.set(word, entry);
    }
  }
  console.log("\nword\toccurrences\tfiles");
  for (const [word, entry] of [...totals].sort((a, b) => b[1].count - a[1].count)) {
    console.log(`${word}\t${entry.count}\t${[...entry.files].join(" ")}`);
  }
}

if (require.main === module) main(process.argv[2]);

module.exports = { scanText };
