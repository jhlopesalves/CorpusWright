import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "./build.mjs";

const output = mkdtempSync(join(tmpdir(), "corpuswright-website-"));
const site = JSON.parse(readFileSync(new URL("pages.json", import.meta.url), "utf8"));
const pages = new Map();
const text = (html) => html.replace(/<(script|style|svg|math)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, " ");
const ids = (html) => [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);

before(() => {
  build(output);
  for (const name of [...site.pages.map((page) => page.output), ...Object.keys(site.redirects)]) {
    pages.set(name, readFileSync(join(output, name), "utf8"));
  }
});

after(() => rmSync(output, { recursive: true, force: true }));

test("every link and every file of a page exists", () => {
  for (const [name, html] of pages) {
    for (const [, address] of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
      if (/^(?:https?:|mailto:)/.test(address)) continue;
      const [path, section] = address.replace(/\?v=\w+/, "").split("#");
      const target = path ? relative(output, resolve(output, dirname(name), path)) : name;
      assert.ok(existsSync(join(output, target)), `${name}: ${address} does not exist`);
      if (section) assert.ok(ids(pages.get(target)).includes(section), `${name}: no section ${section} in ${target}`);
    }
  }
});

test("styles and scripts carry a mark of their contents", () => {
  for (const { output: name } of site.pages) {
    const files = [...pages.get(name).matchAll(/\b(?:src|href)="([^"]*assets\/[\w-]+\.(?:css|js)[^"]*)"/g)].map((match) => match[1]);
    assert.ok(files.length >= 3, name);
    for (const file of files) assert.match(file, /\?v=[0-9a-f]{10}$/, `${name}: ${file}`);
  }
});

test("nothing is loaded from another site", () => {
  for (const [name, html] of pages) {
    assert.doesNotMatch(html, /<(?:script|img|source|iframe)\b[^>]*\bsrc="(?:https?:)?\/\//, name);
    assert.doesNotMatch(html, /<link\b[^>]*rel="(?:stylesheet|preload|icon)"[^>]*href="(?:https?:)?\/\//, name);
  }
  for (const file of ["site.css", "reading.css"]) {
    const css = readFileSync(join(output, "assets", file), "utf8");
    for (const [, address] of css.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
      assert.ok(existsSync(join(output, "assets", address)), `${file}: ${address} does not exist`);
    }
  }
});

test("the program and the Playground use the addresses of the site", () => {
  const program = readFileSync(new URL("../apps/desktop/src/shared/site.ts", import.meta.url), "utf8");
  assert.equal(program.match(/SITE = "([^"]+)"/)[1], site.address);
  assert.equal(program.match(/CORPORA = "([^"]+)"/)[1], site.corpora);
  // Both the page and the workbench inside it download from the corpora's own site, and from no other.
  const workbench = readFileSync(new URL("../apps/desktop/playground-workbench.html", import.meta.url), "utf8");
  for (const html of [pages.get("playground/index.html"), workbench]) {
    assert.equal(html.match(/connect-src ([^;]+);/)[1], `'self' ${site.corpora}`);
  }
});

test("each page has one heading of the first level, no skipped level and no repeated name", () => {
  for (const { output: name } of site.pages) {
    const html = pages.get(name);
    const levels = [...html.slice(html.indexOf("<main"), html.indexOf("</main>")).matchAll(/<h([1-6])\b/g)].map((match) => Number(match[1]));
    assert.equal(levels.filter((level) => level === 1).length, 1, name);
    levels.reduce((above, level) => {
      assert.ok(level <= above + 1, `${name}: a level is skipped`);
      return level;
    });
    assert.equal(new Set(ids(html)).size, ids(html).length, `${name}: a name is repeated`);
    for (const [image] of html.matchAll(/<img\b[^>]*>/g)) assert.match(image, /\balt="/, `${name}: a picture has no description`);
  }
});

test("the text follows the rules of the site", () => {
  for (const [name, html] of pages) {
    assert.doesNotMatch(html.replace(/<annotation\b[\s\S]*?<\/annotation>/g, ""), /\{\{/, `${name}: a mark was not replaced`);
    assert.doesNotMatch(text(html), /\u00b7|&middot;/, `${name}: middle dot`);
    assert.doesNotMatch(text(html), /\b(?:Biber|Egbert|Sardinha)\b/i, `${name}: excluded source`);
    assert.doesNotMatch(text(html), /\bregisters?\b/i, `${name}: "register"`);
  }
});

test("the section names of the earlier site still arrive", () => {
  const earlier = {
    "quick-start.html": ["build-from-source", "source-build"],
    "source-build.html": ["source-build"],
    "about.html": ["what-it-is", "origin", "maintainer", "citation", "status"],
    "concepts/overview.html": [
      "how-to-read-this-section", "how-the-workbench-treats-your-text", "tokens-and-types-why-the-definition-comes-first",
      "frequency-raw-and-normalised", "dispersion-how-evenly-a-word-is-spread", "document-size-concentration", "collocation",
      "concordance-distribution", "lexical-diversity-past-the-type-token-ratio", "vocabulary-structure-hapax-legomena-and-dislegomena",
      "the-frequency-distribution-zipfs-law", "vocabulary-growth-heaps-law", "entropy-shannon-and-normalised",
      "corpus-design-representativeness-balance-dispersion", "reading-the-overview", "how-the-numbers-are-produced", "further-reading",
    ],
  };
  for (const [name, sections] of Object.entries(earlier)) {
    for (const section of sections) assert.ok(ids(pages.get(name)).includes(section), `${name}: ${section}`);
  }
});

test("the download table has the packages of the published release", () => {
  const metadata = JSON.parse(readFileSync(new URL("../release-metadata.json", import.meta.url), "utf8"));
  const { tag, assets } = metadata.publishedDownloads;
  const links = [...pages.get("index.html").matchAll(/releases\/download\/([^"/]+)\/([^"]+)"/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(links.map(([, file]) => file).sort(), Object.values(assets).sort());
  assert.ok(links.every(([release]) => release === tag));
});

test("the published folder is what these pages build", () => {
  const published = fileURLToPath(new URL("../docs", import.meta.url));
  const expected = join(output, "published");
  build(expected, { release: true });
  const files = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => relative(folder, join(entry.parentPath, entry.name))).sort();
  const advice = "Build the site again: node website/build.mjs docs --release";
  assert.deepEqual(files(published), files(expected), advice);
  for (const file of files(expected)) {
    assert.ok(readFileSync(join(published, file)).equals(readFileSync(join(expected, file))), `docs/${file} is out of date. ${advice}`);
  }
});

test("Methods distinguishes sample-length control and the independent-placement bound",()=>{
  const methods=readFileSync(new URL("pages/methods.html",import.meta.url),"utf8");
  assert.match(methods,/type-token ratio[\s\S]*?tends to fall as a text grows/);
  assert.match(methods,/Equal-length windows reduce the dependence on text length[\s\S]*?windows of 100 tokens share 99 tokens[\s\S]*?dependent/);
  assert.match(methods,/upper bound[\s\S]*?all occurrences can fit in a shortest text/);
  assert.match(methods,/independent placement with replacement/);
});

test("each citation of Methods leads to its own entry, and each entry is cited", () => {
  const html = pages.get("concepts/overview.html");
  const [body, after] = html.split('<section id="references">');
  const references = after.slice(0, after.indexOf("</section>"));
  const entries = [...references.matchAll(/<li id="(ref-[a-z-]+-\d{4})">/g)].map((match) => match[1]);
  assert.equal(entries.length, references.match(/<li\b/g).length, "Every entry needs a name");
  const cited = [...body.matchAll(/href="#(ref-[a-z-]+-(\d{4}))">([^<]+)<\/a>/g)];
  assert.equal(cited.length, body.match(/href="#ref-/g).length, "Every citation needs the form of these names");
  assert.ok(entries.length > 20, "The entries of the references need a name");
  for (const [, , year, words] of cited) assert.ok(words.includes(year), `${words} does not lead to a work of ${year}`);
  assert.deepEqual([...new Set(cited.map((match) => match[1]))].sort(), [...entries].sort());
  assert.doesNotMatch(body.slice(body.indexOf('<div class="text">')), /href="#references">[^<]*\d{4}/, "A citation leads to the whole list");
});

test("validation measurements are read from their benchmark records", () => {
  const html = pages.get("concepts/validation.html");
  const matches = [...html.matchAll(/<span data-result="([^"]+)" data-format="([^"]+)">([^<]+)<\/span>/g)];
  assert.ok(matches.length > 100, "Validation must contain the measured results");
  const cache = new Map();
  for (const [, raw, format, actual] of matches) {
    const [file, ...path] = JSON.parse(raw.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    if (!cache.has(file)) cache.set(file, JSON.parse(readFileSync(new URL("../benchmark/results/" + file, import.meta.url), "utf8")));
    const value = path.reduce((o, k) => o[k], cache.get(file));
    assert.ok(Number.isFinite(value), raw);
    const expected = format === "percent" ? (100 * value).toFixed(1) + "%" : format === "percent2" ? (100 * value).toFixed(2) + "%" : format === "decimal" ? value.toFixed(3) : value.toLocaleString("en-GB");
    assert.equal(actual, expected, raw);
    assert.doesNotMatch(file, /(?:K[1-8]|X1|test-candidates|interval-candidates)/, "Unapproved comparisons must remain out of this draft");
  }
  assert.match(html, /<section id="validation-key"/);
  const sealed = JSON.parse(readFileSync(new URL("../benchmark/results/part-c/sealed-test.json", import.meta.url), "utf8"));
  assert.equal(sealed.totals.cells, 44);
  assert.equal(sealed.totals.real_comparisons, 242);
  assert.equal(sealed.totals.exact_match, 0);
  assert.equal(sealed.size_decisions.filter((r) => !r.unequal && !r.any_null_failure && !r.power_withdrawal && r.expected === 3).length, 4);
  assert.equal(sealed.size_decisions.filter((r) => r.unequal && (r.any_null_failure || r.power_withdrawal)).length, 4);
  assert.equal((html.match(/Words with few occurrences are seldom marked, even when the difference is large\./g) ?? []).length, 1);
});

test("the generated phrase examples retain all six fields", () => {
  const html=pages.get("concepts/overview.html");
  for (const [phrase,frequency] of [["look at","9,498"],["look after","1,715"],["look for","23,178"]]) {
    const row=html.match(new RegExp(`<tr><th scope="row"><em>${phrase}</em></th>(.*?)</tr>`))?.[1];
    assert.ok(row, phrase);
    const cells=[...row.matchAll(/<td>(.*?)<\/td>/g)].map(match=>match[1]);
    assert.equal(cells.length,5,phrase);
    assert.equal(cells[0],frequency,phrase);
  }
});
