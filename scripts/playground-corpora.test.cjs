#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  buildRecords,
  displayAuthor,
  fillTemplate,
  formatCsv,
  parseCsv,
  wikiArticleTitle,
} = require("./playground-corpora.cjs");
const { checkCorpora } = require("./check-playground-corpora.cjs");
const { scanText } = require("./list-playground-names.cjs");

const catalogue = {
  modifier: "A. Modifier",
  rightsDate: "2027-01-01",
  corpora: [
    {
      id: "web",
      name: "Web",
      status: "ready",
      licence: { name: "By section" },
      sections: {
        Fiction: { licence: "Public domain", decidedPerText: true, credit: "{author}, {title} (ebook {ebook})." },
        News: { licence: "CC BY 2.5", credit: "Wikinews, '{article}', {link}." },
      },
      exclusions: [{ files: ["news/gone"], verdict: "Leave out", reason: "No licence." }],
    },
    {
      id: "uni",
      name: "University",
      status: "ready",
      licence: { name: "Credit required" },
      sections: {
        News: { credit: "{author}, '{title}'.", require: { author: "Add the author." } },
      },
    },
    {
      id: "speech",
      name: "Speech",
      status: "excluded",
      holdReason: "Awaiting permission.",
      licence: { name: "CC BY-NC-ND 4.0" },
      sections: {},
    },
  ],
};

const fictionRights = [
  { file: "fiction/free", author_as_amalgum: "Austen, Jane", free_in_brazil_1_jan_2027: "yes", protected_until: "", note: "", source: "https://www.gutenberg.org/ebooks/1342" },
  { file: "fiction/late", author_as_amalgum: "Beerbohm, Max, Sir", free_in_brazil_1_jan_2027: "yes", protected_until: "", note: "Died 1956: protected until 31 Dec 2026, free from 1 Jan 2027 only.", source: "https://www.gutenberg.org/ebooks/759" },
  { file: "fiction/closed", author_as_amalgum: "Christie, Agatha", free_in_brazil_1_jan_2027: "no (protected)", protected_until: "31 Dec 2046", note: "", source: "https://www.gutenberg.org/ebooks/863" },
  { file: "fiction/unsure", author_as_amalgum: "Dumas, Alexandre", free_in_brazil_1_jan_2027: "unknown (probably free)", protected_until: "", note: "Translator not named.", source: "https://www.gutenberg.org/ebooks/1259" },
];

function row(corpus, section, file, extra = {}) {
  return { corpus, section, file, title: "A title", author: "", date: "2020-01-01", source: "", licence: "", words: "100", ...extra };
}

test("CSV fields with commas, quotes and line breaks survive a round trip", () => {
  const records = [{ a: 'one, "two"', b: "three\nfour" }];
  const [header, cells] = parseCsv(formatCsv(["a", "b"], records));
  assert.deepEqual(header, ["a", "b"]);
  assert.deepEqual(cells, ['one, "two"', "three\nfour"]);
});

test("AMALGUM author names read forename first", () => {
  assert.equal(displayAuthor("Tarkington, Booth"), "Booth Tarkington");
  assert.equal(displayAuthor("Alger, Horatio, Jr."), "Horatio Alger Jr.");
  assert.equal(displayAuthor("Saki"), "Saki");
});

test("wiki article titles come from the address", () => {
  assert.equal(wikiArticleTitle("https://en.wikinews.org/wiki/Caf%C3%A9_opens_in_Leeds"), "Café opens in Leeds");
  assert.equal(wikiArticleTitle("https://en.wikivoyage.org/wiki?curid=1"), "");
});

test("a credit template reports the fields it could not fill", () => {
  const { text, missing } = fillTemplate("{author}, '{title}'.", { author: "", title: "T" });
  assert.equal(text, ", 'T'.");
  assert.deepEqual(missing, ["author"]);
  assert.throws(() => fillTemplate("{nope}", {}), /unknown credit field/);
});

test("texts that are not free in Brazil are excluded and the rest credited", () => {
  const inventory = [
    row("Web", "Fiction", "fiction/free"),
    row("Web", "Fiction", "fiction/late"),
    row("Web", "Fiction", "fiction/closed"),
    row("Web", "Fiction", "fiction/unsure"),
    row("Web", "News", "news/kept", { source: "https://en.wikinews.org/wiki/Kept_story" }),
    row("Web", "News", "news/gone"),
    row("University", "News", "news/anonymous"),
    row("University", "News", "news/signed", { author: "Ana Souza" }),
    row("Speech", "Dialogues", "dialogue/one"),
  ];
  const { perCorpus, excluded } = buildRecords(inventory, catalogue, fictionRights);
  const web = perCorpus.get("web");
  assert.deepEqual(web.map((r) => r.file), ["fiction/free", "fiction/late", "news/kept"]);
  assert.equal(web[0].credit, "Jane Austen, A title (ebook 1342).");
  assert.equal(web[1].available_from, "2027-01-01");
  assert.equal(web[2].credit, "Wikinews, 'Kept story', https://en.wikinews.org/wiki/Kept_story.");
  assert.deepEqual(
    excluded.map((r) => [r.file, r.verdict]),
    [
      ["fiction/closed", "Do not publish"],
      ["fiction/unsure", "Ask first"],
      ["news/gone", "Leave out"],
      ["dialogue/one", "Ask first"],
    ],
  );
  const uni = perCorpus.get("uni");
  assert.equal(uni[0].status, "held");
  assert.equal(uni[0].hold_reason, "Add the author.");
  assert.equal(uni[1].status, "ready");
  assert.equal(uni[1].credit, "Ana Souza, 'A title'.");
});

test("an unknown corpus or a fiction text without a decision stops the build", () => {
  assert.throws(() => buildRecords([row("Elsewhere", "News", "x")], catalogue, fictionRights), /not in catalogue/);
  assert.throws(() => buildRecords([row("Web", "Fiction", "fiction/new")], catalogue, fictionRights), /no rights decision/);
});

function checkFixture(overrides = {}) {
  const records = [
    { file: "a", section: "News", title: "", author: "", date: "", source: "", licence: "CC BY 2.5", words: "1", link: "", credit: "Credit.", status: "ready", hold_reason: "", available_from: "", processing: "" },
  ];
  const header = Object.keys(records[0]);
  const texts = { web: { header, records: overrides.records || records } };
  const files = new Set(overrides.files || ["web/NOTICE.txt"]);
  const testCatalogue = {
    corpora: [
      { id: "web", name: "Web", status: "ready", licence: { name: overrides.licence || "CC BY 2.5" }, sections: { News: {} } },
    ],
  };
  return checkCorpora(testCatalogue, (id) => texts[id], (relative) => files.has(relative), overrides.rights || [], overrides.excluded || []);
}

test("the check passes a complete corpus", () => {
  assert.deepEqual(checkFixture(), []);
});

test("the check refuses a missing notice, an MIT licence and an empty credit", () => {
  assert.match(checkFixture({ files: [] }).join("\n"), /missing web\/NOTICE\.txt/);
  assert.match(checkFixture({ licence: "MIT" }).join("\n"), /must not be MIT/);
  const blank = [{ file: "a", section: "News", title: "", author: "", date: "", source: "", licence: "CC BY 2.5", words: "1", link: "", credit: " ", status: "held", hold_reason: "", available_from: "", processing: "" }];
  const messages = checkFixture({ records: blank }).join("\n");
  assert.match(messages, /no credit line/);
  assert.match(messages, /held without a reason/);
});

test("the check refuses fiction that is not free in Brazil", () => {
  const rights = [{ file: "a", free_in_brazil_1_jan_2027: "no (protected)" }];
  const messages = checkFixture({ rights }).join("\n");
  assert.match(messages, /not in excluded\.csv/);
});

test("capitalised words that do not open a line are listed as possible names", () => {
  const { words, censored } = scanText("*ELN: Ontem a gente foi com o Pedro / lá em yyy //\neu vi a Maria\n");
  assert.deepEqual([...words.keys()], ["Pedro", "Maria"]);
  assert.equal(censored, 1);
});
