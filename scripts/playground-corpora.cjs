#!/usr/bin/env node
"use strict";

// Builds the per-text records of the browser playground's corpora from the
// playground inventory (one row per text) and the rights decisions recorded in
// third-party/playground-corpora/. The inventory itself stays outside the
// repository; its checksum is recorded in build.json so the output can be
// traced back to it.
//
// Usage: node scripts/playground-corpora.cjs --inventory <playground-texts.csv>

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const CORPORA_DIR = path.join(ROOT, "third-party/playground-corpora");
const CATALOGUE_PATH = path.join(CORPORA_DIR, "catalogue.json");
const FICTION_RIGHTS_PATH = path.join(CORPORA_DIR, "amalgum-fiction-rights.csv");

const TEXT_COLUMNS = [
  "file",
  "section",
  "title",
  "author",
  "date",
  "source",
  "licence",
  "words",
  "link",
  "credit",
  "status",
  "hold_reason",
  "available_from",
  "processing",
];

const EXCLUDED_COLUMNS = ["corpus", "section", "file", "title", "author", "verdict", "reason"];

// AMALGUM gives authors as "Surname, Forename" with honorifics after a second
// comma. These are the names that a plain swap would render wrongly.
const AUTHOR_DISPLAY_OVERRIDES = new Map([
  ["Alger, Horatio, Jr.", "Horatio Alger Jr."],
  ["Fox, John, Jr.", "John Fox Jr."],
  ["Tolstoy, Leo, graf", "Leo Tolstoy"],
  ["Beerbohm, Max, Sir", "Max Beerbohm"],
  ["Orczy, Emmuska Orczy, Baroness", "Baroness Orczy"],
  ["Caine, Hall, Sir", "Hall Caine"],
]);

const LITERATURE_LICENCE_SHORT = new Map([
  ["Creative Commons Atribuição-Compartilhamento pela mesma licença 2.5 Brazil", "CC BY-SA 2.5 BR"],
  ["Creative Commons Atribuição-Compartilhamento pela mesma licença2.5 Brazil", "CC BY-SA 2.5 BR"],
  ["CC BY 2.5 BR", "CC BY 2.5 BR"],
  ["CC BY 3.0", "CC BY 3.0"],
  ["CC0 1.0", "CC0 1.0"],
  ["Creative Commons Public Domain", "Creative Commons public domain mark"],
]);

const FICTION_FREE = /^yes\b/;

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error("CSV ends inside a quoted field");
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function readCsvRecords(filePath) {
  const text = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  const [header, ...body] = parseCsv(text);
  return body
    .filter((cells) => cells.length > 1 || cells[0] !== "")
    .map((cells, rowIndex) => {
      if (cells.length !== header.length) {
        throw new Error(
          `${path.basename(filePath)} row ${rowIndex + 2}: ${cells.length} fields, expected ${header.length}`,
        );
      }
      return Object.fromEntries(header.map((name, column) => [name, cells[column]]));
    });
}

function csvField(value) {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function formatCsv(columns, records) {
  const lines = [columns.join(",")];
  for (const record of records) lines.push(columns.map((name) => csvField(record[name])).join(","));
  return `${lines.join("\n")}\n`;
}

function tidy(value) {
  return value.trim().replace(/\s+/g, " ");
}

function displayAuthor(raw) {
  const name = tidy(raw);
  if (AUTHOR_DISPLAY_OVERRIDES.has(name)) return AUTHOR_DISPLAY_OVERRIDES.get(name);
  const parts = name.split(", ");
  if (parts.length === 2) return `${parts[1]} ${parts[0]}`;
  return name;
}

function wikiArticleTitle(url) {
  const match = /\/wiki\/([^?#]+)$/.exec(url);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).replace(/_/g, " ");
  } catch {
    return match[1].replace(/_/g, " ");
  }
}

function gutenbergEbook(value) {
  const match = /gutenberg\.org\/ebooks\/(\d+)/.exec(value);
  return match ? match[1] : "";
}

// Fields a credit template may use, derived from one inventory row.
function deriveFields(row, corpus, catalogue, fictionRight) {
  const basename = row.file.slice(row.file.lastIndexOf("/") + 1);
  const yearMatch = /^\d{4}/.exec(row.date.trim());
  const fields = {
    title: tidy(row.title),
    author: tidy(row.author),
    date: row.date.trim(),
    year: yearMatch ? yearMatch[0] : "",
    source: row.source.trim(),
    basename,
    modifier: catalogue.modifier,
    modified: corpus.modified || "",
    link: /^https?:\/\//.test(row.source.trim()) ? row.source.trim() : "",
    article: "",
    ebook: "",
    rights: "",
    journal: "",
    doi: "",
    licenceShort: "",
  };

  fields.article = wikiArticleTitle(fields.link) || fields.title.replace(/^part\d+_/, "");
  if (fictionRight) {
    fields.author = displayAuthor(fictionRight.author_as_amalgum || row.author);
    fields.ebook = gutenbergEbook(fictionRight.source);
    fields.link = fields.ebook ? `https://www.gutenberg.org/ebooks/${fields.ebook}` : "";
  }
  if (corpus.id === "british-english") {
    if (row.section === "Fiction" || row.section === "Non-fiction books") {
      fields.ebook = /^\d+$/.test(basename) ? basename : "";
      fields.link = fields.ebook ? `https://www.gutenberg.org/ebooks/${fields.ebook}` : "";
    }
    if (row.section === "Science") {
      const match = /^(.*), doi:(\S+)$/.exec(fields.source);
      if (match) {
        fields.journal = match[1];
        fields.doi = match[2];
        fields.link = `https://doi.org/${match[2]}`;
      }
    }
  }
  if (corpus.id === "oanc") {
    const rights = row.licence.replace(/^OANC licence\.\s*/, "").trim();
    if (rights.startsWith("©")) fields.rights = `${rights}. `;
    else if (/open access licence/i.test(rights)) fields.rights = "Open access licence of its publisher. ";
  }
  if (corpus.id === "carolina" && row.section === "Literature") {
    fields.licenceShort = LITERATURE_LICENCE_SHORT.get(row.licence.trim()) || "";
  }
  return fields;
}

function fillTemplate(template, fields) {
  const missing = [];
  const text = template.replace(/\{(\w+)\}/g, (_, name) => {
    const value = fields[name];
    if (value === undefined) throw new Error(`unknown credit field {${name}}`);
    if (value === "" && name !== "rights") missing.push(name);
    return value;
  });
  return { text, missing };
}

function filesIn(groups) {
  const map = new Map();
  for (const group of groups || []) for (const file of group.files) map.set(file, group);
  return map;
}

function corpusByName(catalogue) {
  return new Map(catalogue.corpora.map((corpus) => [corpus.name, corpus]));
}

// Inventory names that differ from the catalogue's display names.
const INVENTORY_ALIASES = new Map([["São Paulo speech (NURC-SP)", "nurc-sp"]]);

function buildRecords(inventory, catalogue, fictionRights) {
  const byName = corpusByName(catalogue);
  const byId = new Map(catalogue.corpora.map((corpus) => [corpus.id, corpus]));
  const fictionByFile = new Map(fictionRights.map((right) => [right.file, right]));
  const perCorpus = new Map(catalogue.corpora.map((corpus) => [corpus.id, []]));
  const excluded = [];
  const seen = new Set();

  for (const row of inventory) {
    const corpus = byName.get(row.corpus) || byId.get(INVENTORY_ALIASES.get(row.corpus));
    if (!corpus) throw new Error(`inventory corpus not in catalogue: ${row.corpus}`);
    const key = `${corpus.id}\u0000${row.file}`;
    if (seen.has(key)) throw new Error(`duplicate inventory file ${corpus.id}/${row.file}`);
    seen.add(key);

    const base = {
      corpus: corpus.name,
      section: row.section,
      file: row.file,
      title: tidy(row.title),
      author: tidy(row.author),
    };

    if (corpus.status === "excluded") {
      excluded.push({ ...base, verdict: "Ask first", reason: corpus.holdReason });
      continue;
    }
    const exclusion = filesIn(corpus.exclusions).get(row.file);
    if (exclusion) {
      excluded.push({ ...base, verdict: exclusion.verdict, reason: exclusion.reason });
      continue;
    }

    const section = corpus.sections[row.section];
    if (!section) throw new Error(`section not in catalogue: ${corpus.id}/${row.section}`);
    // Sections whose rights were decided text by text, in amalgum-fiction-rights.csv.
    const fictionRight = section.decidedPerText ? fictionByFile.get(row.file) : undefined;
    if (section.decidedPerText) {
      if (!fictionRight) throw new Error(`no rights decision for ${corpus.id} ${row.file}`);
      const verdict = fictionRight.free_in_brazil_1_jan_2027;
      if (!FICTION_FREE.test(verdict)) {
        const until = fictionRight.protected_until ? ` Protected until ${fictionRight.protected_until}.` : "";
        const note = fictionRight.note ? ` ${fictionRight.note}` : "";
        excluded.push({
          ...base,
          author: displayAuthor(fictionRight.author_as_amalgum),
          verdict: verdict.startsWith("unknown") ? "Ask first" : "Do not publish",
          reason: `Free in Brazil on 1 January 2027: ${verdict}.${until}${note}`.trim(),
        });
        continue;
      }
    }

    const fields = deriveFields(row, corpus, catalogue, fictionRight);
    const { text: credit, missing } = fillTemplate(section.credit, fields);

    const holds = [];
    for (const [field, reason] of Object.entries(section.require || {})) {
      if (!fields[field]) holds.push(reason);
    }
    const explicitHold = filesIn(corpus.holds).get(row.file);
    if (explicitHold) holds.push(explicitHold.reason);
    const unexplained = missing.filter((name) => !(section.require || {})[name]);
    if (unexplained.length > 0) {
      holds.push(`Credit line lacks ${unexplained.join(", ")}.`);
    }

    let availableFrom = "";
    let processing = corpus.processing || "";
    if (fictionRight) {
      if (/free from 1 Jan 2027 only/.test(fictionRight.note)) availableFrom = catalogue.rightsDate;
      if (/trimming the opening/.test(fictionRight.free_in_brazil_1_jan_2027)) {
        processing = "Start the excerpt at Gogol's preface: the opening carries the end of John Cournos's introduction and the edition's bibliography, which are still protected.";
      }
    }

    perCorpus.get(corpus.id).push({
      file: row.file,
      section: row.section,
      title: base.title,
      author: fields.author,
      date: fields.date,
      source: fields.source,
      licence: section.licence || row.licence.trim(),
      words: row.words,
      link: fields.link,
      credit,
      status: holds.length > 0 ? "held" : "ready",
      hold_reason: holds.join(" "),
      available_from: availableFrom,
      processing,
    });
  }
  return { perCorpus, excluded };
}

function summarise(perCorpus, excluded) {
  const summary = {};
  for (const [id, records] of perCorpus) {
    summary[id] = {
      texts: records.length,
      ready: records.filter((record) => record.status === "ready").length,
      held: records.filter((record) => record.status === "held").length,
    };
  }
  summary.excluded = excluded.length;
  return summary;
}

function sha256File(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function main(argv) {
  const index = argv.indexOf("--inventory");
  if (index === -1 || !argv[index + 1]) {
    console.error("usage: node scripts/playground-corpora.cjs --inventory <playground-texts.csv>");
    process.exit(2);
  }
  const inventoryPath = path.resolve(argv[index + 1]);
  const catalogue = JSON.parse(fs.readFileSync(CATALOGUE_PATH, "utf8"));
  const inventory = readCsvRecords(inventoryPath);
  const fictionRights = readCsvRecords(FICTION_RIGHTS_PATH);
  const { perCorpus, excluded } = buildRecords(inventory, catalogue, fictionRights);

  for (const corpus of catalogue.corpora) {
    if (corpus.status === "excluded") continue;
    const directory = path.join(CORPORA_DIR, corpus.id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "texts.csv"), formatCsv(TEXT_COLUMNS, perCorpus.get(corpus.id)));
  }
  fs.writeFileSync(path.join(CORPORA_DIR, "excluded.csv"), formatCsv(EXCLUDED_COLUMNS, excluded));

  const summary = summarise(perCorpus, excluded);
  const build = {
    inventory: { rows: inventory.length, sha256: sha256File(inventoryPath) },
    fictionRights: { rows: fictionRights.length, sha256: sha256File(FICTION_RIGHTS_PATH) },
    summary,
  };
  fs.writeFileSync(path.join(CORPORA_DIR, "build.json"), `${JSON.stringify(build, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) main(process.argv.slice(2));

module.exports = {
  CATALOGUE_PATH,
  CORPORA_DIR,
  EXCLUDED_COLUMNS,
  FICTION_RIGHTS_PATH,
  TEXT_COLUMNS,
  buildRecords,
  deriveFields,
  displayAuthor,
  fillTemplate,
  formatCsv,
  parseCsv,
  readCsvRecords,
  summarise,
  tidy,
  wikiArticleTitle,
};
