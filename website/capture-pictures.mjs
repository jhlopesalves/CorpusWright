/**
 * Takes the pictures of the analysis screens from a staged Playground, in both themes.
 *
 *   node website/build-playground.mjs <stage>/CorpusWright
 *   node website/capture-pictures.mjs <stage> <folder> [name ...]
 *
 * The stage also needs the folder corpuswright-corpora, with the published catalogue and the files
 * of British English and Machado de Assis. PLAYWRIGHT_MODULE is the address of Playwright, when
 * Node does not find it by its name. The pictures are PNG files of twice the size; the site keeps
 * them as WebP, in assets/pictures.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { serveCorpora } from "./staged-corpora.mjs";

const [stage, output] = process.argv.slice(2, 4).map((folder) => resolve(folder));
const names = process.argv.slice(4);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");

const comparison = (tab, view, more) => `british-english/keyness//${tab}/${encodeURIComponent(
  JSON.stringify({ a: "Fiction", b: "Non-fiction books", view, word: "yes", ...more }))}`;
const button = (frame, name) => frame.getByRole("button", { name, exact: true });

/**
 * Each picture has an address, a size, the text that shows when its screen is complete, and the
 * steps that lead to it. It begins below the bar of the application, or with the bar.
 */
const PICTURES = {
  corpus: {
    address: "british-english/corpus", size: [1120, 680], complete: "types occur once",
    async steps(frame) {
      await frame.locator('[data-figure="spectrum"]').getByRole("button", { name: /^Method/ }).click();
      await frame.getByText("In this corpus").first().waitFor();
      await frame.locator('section[data-part="vocabulary"]').evaluate((part) => part.scrollIntoView({ block: "start" }));
    },
  },
  words: {
    address: "british-english/words", size: [1200, 771], complete: "alphabetic types",
    async steps(frame) {
      await frame.getByRole("checkbox", { name: "Hide stopwords" }).first().check();
      await frame.locator("#words-view").getByText("4,287").first().waitFor();
    },
  },
  search: {
    address: "british-english/search/sort of/lines", size: [1120, 720], complete: "683 occurrences in 113 of 522 texts",
    async steps(frame) {
      await button(frame, "Left context").click();
      await frame.getByText("3L").first().waitFor();
    },
  },
  collocates: { address: "british-english/search/sort of/collocates", size: [1120, 740], room: 92, complete: "Co-occurrences within 5 tokens" },
  spread: { address: "british-english/search/sort of/dispersion", size: [1120, 800], complete: "34 of 34 texts" },
  ngrams: { address: "british-english/ngrams/kind of, sort of", size: [1120, 760], complete: "Whole corpus" },
  sequences: { address: "british-english/ngrams", size: [1240, 780], complete: "my hon friend" },
  keywords: { address: comparison("words", "estimates"), size: [1200, 1120], complete: "10 full comparisons", also: "2,000 shuffles", end: ".keyness-content > .key-caption" },
  "keywords-texts": { address: comparison("words", "texts"), size: [1200, 1120], complete: "Every text", end: ".key-list-row >> nth=6" },
  "keyness-parts": { address: comparison("parts", "estimates", { part: "PRON" }), size: [1200, 1120], complete: "Pronoun in every text", end: ".keyness-content > .key-caption" },
  playground: { address: "machado/search/olhos/lines", size: [1360, 724], complete: "3,965 occurrences in 210 of 246 texts", bar: true },
};

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".webp": "image/webp", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  try {
    let path = resolve(stage, "." + decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    assert.ok(path.startsWith(stage + sep) || path === stage);
    if ((await stat(path)).isDirectory()) path = join(path, "index.html");
    const body = await readFile(path);
    response.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream", "content-length": body.length });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end();
  }
});

async function take(browser, root, name) {
  const { address, size: [width, height], complete, also, steps, end, bar, room = 120 } = PICTURES[name];
  const context = await browser.newContext({ viewport: { width, height: height + room }, deviceScaleFactor: 2, reducedMotion: "reduce" });
  await serveCorpora(context, stage);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${root}#${address.split("/").map((part) => part.includes("%") ? part : encodeURIComponent(part)).join("/")}`);
  const frame = page.frameLocator("#playground-frame");
  for (const text of [complete, also].filter(Boolean)) await frame.getByText(text).first().waitFor({ timeout: 120_000 });
  await steps?.(frame);
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await frame.locator("#theme-toggle").click();
    await page.mouse.move(0, 0);
    await frame.locator("body").evaluate(async () => {
      document.activeElement?.blur();
      await document.fonts.ready;
      await new Promise((done) => setTimeout(done, 600));
    });
    const header = await frame.locator("header").first().boundingBox();
    const y = bar ? 0 : header.y + header.height;
    let size = height;
    if (end) {
      const last = await frame.locator(end).boundingBox();
      size = Math.min(height, last.y + last.height - y + 16);
    }
    await page.screenshot({ path: join(output, `${name}-${theme}.png`), animations: "disabled", clip: { x: 0, y, width, height: size } });
  }
  assert.deepEqual(errors, [], name);
  await context.close();
  console.log(name);
}

for (const name of names) assert.ok(PICTURES[name], `No picture called ${name}`);
await mkdir(output, { recursive: true });
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch();
try {
  for (const name of names.length ? names : Object.keys(PICTURES)) {
    await take(browser, `http://127.0.0.1:${server.address().port}/CorpusWright/playground/`, name);
  }
} finally {
  await browser.close();
  server.close();
}
