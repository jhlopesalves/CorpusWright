/**
 * Builds the website from the pages, figures and values of this folder.
 *
 *   node website/build.mjs [folder] [--release]
 *
 * The pages go to target/website when no folder is given. The published site is the folder docs,
 * built with --release; it is never edited by hand. Pictures of the application are optional
 * during development: a missing one is left out and listed. With --release it stops the build.
 *
 * Marks used in the pages:
 *   {{name}}                                   a number of values.json, or a fact of the release
 *   {{figure name|colour|title|caption}}       figures/name-wide.svg and figures/name-small.svg
 *   {{drawing name}}                           figures/name.svg
 *   {{picture name|description|caption}}       assets/pictures/name.webp, or name-light and name-dark
 *   {{cleaning rules}} {{collocates}} {{downloads}}
 *   $...$ and $$...$$                          formulae
 * A link to a section, such as #dispersion, leads to the page that holds it.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validationFacts } from "./validation.mjs";

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const KATEX = join(ROOT, "apps/desktop/node_modules/katex/dist");
const RULES = join(ROOT, "apps/desktop/src/features/prepare/screen/rules.ts");
const REPOSITORY = "https://github.com/jhlopesalves/CorpusWright";

const read = (...path) => readFileSync(join(HERE, ...path), "utf8");
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const unescape = (text) => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** The facts of the published release, from the record that the release tools keep. */
function releaseFacts(site) {
  const metadata = JSON.parse(readFileSync(join(ROOT, "release-metadata.json"), "utf8"));
  const { tag, date: published, assets, sizes } = metadata.publishedDownloads;
  const date = new Date(`${published}T12:00:00Z`);
  const rows = site.packages.map(({ id, system, label }) => {
    const file = assets[id];
    assert.ok(file, `No published package for ${id}`);
    const size = `${(sizes[id] / 1e6).toFixed(1)} MB`;
    return `          <tr data-system="${system}"><td><a href="${REPOSITORY}/releases/download/${tag}/${file}" aria-label="Download for ${label}">${label}</a></td>`
      + `<td>${file.slice(file.lastIndexOf("."))}</td><td>${size}</td><td><span class="disc"><svg class="down" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">`
      + '<path d="M10 3v9.5M6 9l4 4 4-4"/><path d="M4 16.5h12"/></svg></span></td></tr>';
  });
  return {
    version: tag.slice(1),
    stage: tag.match(/-(alpha|beta)\.\d+$/)[1],
    downloads: rows.join("\n"),
    "release address": `${REPOSITORY}/releases/tag/${tag}`,
    "release date": date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
    "release year": String(date.getUTCFullYear()),
  };
}

/** The effect of each cleaning rule. The groups, the order and the names come from the Prepare screen. */
const RULE_EFFECTS = {
  normalize_unicode: "Uses canonical Unicode composition (NFC), for example by combining a letter and its separate accent mark where a composed character exists. Accents and case are preserved.",
  expand_ligatures: "Expands joined characters into their component letters: ﬁ becomes fi, and ﬂ becomes fl.",
  remove_invisible_controls: "Removes soft hyphens, zero-width spaces, byte-order marks and certain control characters.",
  replace_diacritics: "Removes accents and other diacritics, which can merge distinct word forms. In Portuguese, <em>avó</em> and <em>avô</em> both become <em>avo</em>.",
  lowercase: "Converts the processed text to lower case, including its appearance in the concordance. Type counts already ignore case by default.",
  normalize_whitespace_line_endings: "Trims the ends of lines, collapses repeated spaces and consecutive blank lines, and normalises line endings.",
  repair_wrapped_pdf_line_breaks: "Reconstructs paragraphs broken at a fixed line width. Paragraph boundaries are inferred, so check texts containing verse, lists or short headings.",
  remove_isolated_page_markers: "Removes lines consisting solely of a page label, such as 23, - 23 -, Page 23 or xiv.",
  remove_figure_table_captions: "Removes lines beginning with a caption label, such as Figure 1, Table 1, Tabela 1 or Quadro 1.",
  remove_url_only_lines: "Removes lines consisting solely of a URL.",
  remove_email_only_lines: "Removes lines consisting solely of an email address.",
  remove_doi_only_lines: "Removes lines consisting solely of a DOI (digital object identifier).",
  remove_obvious_extraction_noise: "Removes lines identified as obvious extraction noise, such as symbol sequences, markup fragments and illegible text.",
  remove_pdf_code_like_blocks: "Removes blocks identified as source code in text extracted from PDF files.",
  remove_pdf_formula_like_lines: "Removes lines identified as displayed formulae in text extracted from PDF files.",
};

/** The cleaning rules. A rule of the Prepare screen without an effect here stops the build. */
function cleaningRules() {
  const literal = readFileSync(RULES, "utf8").match(/export const groups = (\[[\s\S]*?\n\]) as const;/)?.[1];
  assert.ok(literal, "The groups of cleaning rules were not found in rules.ts");
  const groups = new Function(`return ${literal}`)();
  assert.deepEqual(groups.flatMap(([, rules]) => rules.map(([key]) => key)).sort(), Object.keys(RULE_EFFECTS).sort(),
    "The effects described here must be those of the rules in rules.ts");
  return groups.map(([group, rules]) => {
    const rows = rules.map(([key, name]) => `<tr><th scope="row">${escape(name)}</th><td>${RULE_EFFECTS[key]}</td></tr>`);
    return `<table class="rules"><caption>${escape(group)}</caption><thead><tr><th scope="col">Rule</th><th scope="col">Effect</th></tr></thead><tbody>\n${rows.join("\n")}\n</tbody></table>`;
  }).join("\n");
}

/** The first collocates of "sort of" by each measure. */
function collocates({ collocates: lists }) {
  const measures = { g2: "G²", zScore: "z-score", mi: "MI", logRatio: "Log ratio", mi3: "MI³", tScore: "t-score" };
  const names = Object.keys(measures);
  const rows = lists.g2.map((_, rank) => `<tr><th scope="row">${rank + 1}</th>${names.map((name) => {
    const [word, count] = lists[name][rank];
    return `<td><em>${escape(word)}</em> <small>${count}</small></td>`;
  }).join("")}</tr>`);
  return '<figure><div class="scroll"><table class="ranking"><thead><tr><td></td>'
    + `${names.map((name) => `<th scope="col">${measures[name]}</th>`).join("")}</tr></thead><tbody>\n${rows.join("\n")}\n</tbody></table></div>`
    + "<figcaption>Collocates of <em>sort of</em> in British English, five tokens on each side, with the number of co-occurrences. Words less frequent near the query than expected are not listed.</figcaption></figure>";
}

function figure(name, colour, title, caption) {
  const sizes = ["wide", "small"].map((size) => `<div class="${size}">${read("figures", `${name}-${size}.svg`)}</div>`);
  return `<figure class="plot" id="figure-${name}" style="--c:var(--t${colour})"><p class="name">${title}</p>\n${sizes.join("\n")}\n<figcaption>${caption}</figcaption></figure>`;
}

/** Width and height of a WebP file. */
function pictureSize(file) {
  const data = readFileSync(file);
  const kind = data.toString("latin1", 12, 16);
  if (kind === "VP8X") return [data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1];
  assert.equal(kind, "VP8 ", `${file}: expected a WebP picture without alpha`);
  return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff];
}

function picture(name, description, caption, missing) {
  const single = existsSync(join(HERE, "assets/pictures", `${name}.webp`));
  const files = single ? [[name, ""]] : [[`${name}-light`, "in-light"], [`${name}-dark`, "in-dark"]];
  const absent = files.filter(([file]) => !existsSync(join(HERE, "assets/pictures", `${file}.webp`)));
  if (absent.length > 0) {
    missing.add(name);
    return "";
  }
  const images = files.map(([file, theme]) => {
    const [width, height] = pictureSize(join(HERE, "assets/pictures", `${file}.webp`));
    return `<img${theme && ` class="${theme}"`} src="assets/pictures/${file}.webp" width="${width}" height="${height}"${name === "map" ? "" : ' loading="lazy"'} alt="${escape(description)}">`;
  });
  const button = `<button class="shot ${name}" type="button" aria-label="Enlarge the picture">${images.join("")}</button>`;
  return caption ? `<figure class="${name}">${button}<figcaption class="caption">${caption}</figcaption></figure>` : button;
}

/** Sets the formulae as HTML and MathML, so that a page needs no script to show them. */
function setFormulae(html) {
  const katex = require(join(KATEX, "katex.js"));
  const set = (tex, displayMode) => katex.renderToString(unescape(tex).trim(), { displayMode, output: "htmlAndMathml", throwOnError: true });
  return html
    .replace(/\$\$([\s\S]*?)\$\$/g, (_, tex) => `<div class="formula" tabindex="0">${set(tex, true)}</div>`)
    .replace(/\$([^$]+?)\$/g, (_, tex) => set(tex, false));
}

function contents({ contents: groups, labels = {} }, html) {
  const title = (id) => {
    const heading = html.match(new RegExp(`<section id="${id}"><h2>(.*?)</h2>`))?.[1];
    assert.ok(heading, `No section called ${id}`);
    return labels[id] ?? heading;
  };
  const lists = groups.map(([name, ids]) =>
    `<h2>${name}</h2><ul>${ids.map((id) => `<li><a href="#${id}">${title(id)}</a></li>`).join("")}</ul>`);
  return `<nav class="contents" aria-label="Contents"><details open><summary>Contents</summary>${lists.join("\n")}</details></nav>`;
}

/** Keeps the section names of the earlier site, so that old links still arrive. */
function keepFormerNames(html, names = {}) {
  for (const [former, present] of Object.entries(names)) {
    const mark = `id="${present}"`;
    assert.equal(html.split(mark).length, 2, `${former} leads to ${present}, which is not there once`);
    // The mark goes inside the heading, where it takes no place of its own.
    html = html.replace(new RegExp(`(<h3[^>]*${mark}[^>]*>|${mark}[^>]*>\\s*<h2>)`), `$1<span id="${former}"></span>`);
    assert.ok(html.includes(`id="${former}"`), `${present} has no heading for ${former}`);
  }
  return html;
}

function main(page, facts, missing) {
  let html = read("pages", page.source).trim();
  // Numbers first, because the captions of figures and pictures contain them.
  html = html.replace(/\{\{([^{}]+)\}\}/g, (mark, name) => facts[name] ?? mark);
  html = html.replace(/\{\{(\w+) ([^{}]+)\}\}/g, (mark, kind, inside) => {
    const [name, ...rest] = inside.split("|");
    if (kind === "figure") return figure(name, ...rest);
    if (kind === "drawing") return read("figures", `${name}.svg`);
    if (kind === "picture") return picture(name, rest[0], rest[1], missing);
    return mark;
  });
  const unknown = html.match(/\{\{[^{}]*\}\}/);
  assert.equal(unknown, null, `${page.source}: unknown mark ${unknown?.[0]}`);
  html = setFormulae(html);
  if (!page.heading) return html;
  const head = `<header class="head axis"><h1>${page.heading}</h1><p class="lede">${page.description}</p></header>`;
  html = page.contents ? `<div class="doc axis">${contents(page, html)}<div class="text">\n${html}\n</div></div>` : html;
  return keepFormerNames(`${head}\n${html}`, page.formerNames);
}

/** Leads each link to the page that holds its section, and each file to its folder. */
function placeLinks(html, page, owners) {
  const up = "../".repeat(page.output.split("/").length - 1);
  return html
    .replace(/href="#([^"]+)"/g, (link, id) => {
      const owner = owners.get(id);
      assert.ok(owner, `${page.source}: no section called ${id}`);
      if (owner.id === id) return `href="${up}${owner.output === "playground/index.html" ? "playground/" : owner.output}"`;
      return owner.output === page.output ? link : `href="${up}${owner.output}#${id}"`;
    })
    .replace(/((?:src|href)=")assets\//g, `$1${up}assets/`);
}

/**
 * Adds a mark of the contents to the address of a style or a script. Browsers keep these files for
 * some minutes, and without the mark a new page could be shown with the former ones.
 */
export function addressWithVersion(address, contents) {
  const text = contents.toString("utf8").replaceAll("\r\n", "\n");
  return `${address}?v=${createHash("sha256").update(text).digest("hex").slice(0, 10)}`;
}

function versionFiles(html) {
  return html.replace(/((?:src|href)=")(assets\/[\w-]+\.(?:css|js))"/g, (_, start, file) =>
    `${start}${addressWithVersion(file, readFileSync(join(HERE, file)))}"`);
}

function redirect(target, address) {
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex, follow">
<title>CorpusWright</title>
<link rel="canonical" href="${address}${target}">
<meta http-equiv="refresh" content="0; url=${target}">
</head>
<body>
<p>This page has moved to <a href="${target}">${target}</a>.</p>
</body>
</html>
`;
}

/** Builds the site into a folder and returns the names of the pictures that are still missing. */
export function build(output, { release = false } = {}) {
  const site = JSON.parse(read("pages.json"));
  const values = JSON.parse(read("values.json"));
  const facts = { ...values.numbers, ...validationFacts(), ...releaseFacts(site), "cleaning rules": cleaningRules(), collocates: collocates(values) };
  const missing = new Set();
  const layout = read("layout.html");
  const mains = site.pages.map((page) => main(page, facts, missing));

  const owners = new Map();
  site.pages.forEach((page, index) => {
    page.id = page.source.replace(".html", "");
    for (const id of [page.id, ...[...mains[index].matchAll(/\bid="([^"]+)"/g)].map((match) => match[1])]) {
      // The skip link and "main" belong to every page. A page's own section comes before another page's.
      if (!owners.has(id)) owners.set(id, page);
    }
  });

  if (release) assert.deepEqual([...missing], [], "Pictures missing from website/assets/pictures");
  rmSync(output, { recursive: true, force: true });
  site.pages.forEach((page, index) => {
    const navigation = site.pages.filter((item) => item.navigation).map((item) =>
      `    <a href="#${item.id}"${item === page ? ' aria-current="page"' : ""}>${item.navigation}</a>`);
    const hasFormulae = mains[index].includes('class="katex');
    const styles = [page.id === "playground" && "assets/playground.css", hasFormulae && "assets/katex/katex.min.css", "assets/site.css", page.heading && "assets/reading.css"].filter(Boolean);
    const parts = {
      title: page.title,
      description: page.description,
      address: site.address + (page.output === "index.html" ? "" : page.output.replace(/index\.html$/, "")),
      site: site.address,
      home: "#home",
      styles: styles.map((file) => `<link rel="stylesheet" href="${file}">`).join("\n") + (page.hidden ? '\n<meta name="robots" content="noindex, follow">' : ""),
      navigation: navigation.join("\n"),
      "main class": page.heading ? "wrap" : "home",
      main: mains[index],
    };
    let html = layout.replace(/\{\{([^{}]+)\}\}/g, (_, name) => parts[name]);
    if (page.id === "playground") {
      html = html.replace("<head>", `<head>\n<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; connect-src 'self' ${site.corpora}; frame-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'">`)
        .replace("</body>", '<!-- playground-runtime -->\n</body>');
    }
    const own = new Map([...owners, ...[...html.matchAll(/\bid="([^"]+)"/g)].map((match) => [match[1], page])]);
    const file = join(output, page.output);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, placeLinks(versionFiles(html), page, own));
  });
  for (const [file, target] of Object.entries(site.redirects)) writeFileSync(join(output, file), redirect(target, site.address));

  cpSync(join(HERE, "assets"), join(output, "assets"), { recursive: true });
  // GitHub Pages serves the files as they are.
  writeFileSync(join(output, ".nojekyll"), "");
  mkdirSync(join(output, "assets/katex/fonts"), { recursive: true });
  cpSync(join(KATEX, "katex.min.css"), join(output, "assets/katex/katex.min.css"));
  cpSync(join(dirname(KATEX), "LICENSE"), join(output, "assets/katex/LICENSE"));
  for (const font of readdirSync(join(KATEX, "fonts")).filter((name) => name.endsWith(".woff2"))) {
    cpSync(join(KATEX, "fonts", font), join(output, "assets/katex/fonts", font));
  }
  return [...missing];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv.slice(2).find((argument) => !argument.startsWith("--"));
  const output = resolve(folder ?? join(ROOT, "target/website"));
  const missing = build(output, { release: process.argv.includes("--release") });
  console.log(`Website built in ${output}.`);
  if (missing.length > 0) console.log(`Pictures still missing: ${missing.join(", ")}.`);
}
