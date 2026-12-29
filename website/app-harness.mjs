/** What the browser tests of the application share: the server, the browser and the corpora. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

/** The browser that BROWSER names, or Chromium. */
export const BROWSER = process.env.BROWSER || "chromium";

export async function browserType() {
  if (!process.env.PLAYWRIGHT_MODULE) throw new Error("PLAYWRIGHT_MODULE is required.");
  const type = (await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href))[BROWSER];
  if (!["chromium", "firefox"].includes(BROWSER) || !type) throw new Error(`BROWSER is chromium or firefox, and not ${BROWSER}.`);
  return type;
}

export const launchOptions = BROWSER === "firefox" ? { headless: true } : {
  executablePath: process.env.CHROME_EXECUTABLE || undefined,
  headless: true,
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
};

export async function launch() {
  return (await browserType()).launch(launchOptions);
}

/** Serve the staged site, as the website does. A test can add answers of its own, and change the page. */
export async function serve(stage, answers = {}, page = (html) => html) {
  const server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url, "http://localhost");
      if (answers[pathname]) {
        const parts = [];
        for await (const part of request) parts.push(part);
        const { type, body } = answers[pathname](Buffer.concat(parts).toString());
        response.writeHead(200, { "content-type": type });
        response.end(body);
        return;
      }
      let path = resolve(stage, "." + decodeURIComponent(pathname));
      assert.ok(path.startsWith(stage + sep) || path === stage);
      if ((await stat(path)).isDirectory()) path = join(path, "index.html");
      let body = await readFile(path);
      if (extname(path) === ".html") body = Buffer.from(page(body.toString()));
      response.writeHead(200, {
        "content-type": MIME[extname(path)] ?? "application/octet-stream",
        "content-length": body.length,
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { server, origin, address: `${origin}/CorpusWright/app/` };
}

/** A folder for the files of a test. The answer takes it away again. */
export async function temporaryFolder() {
  const folder = await mkdtemp(join(tmpdir(), "cw-app-"));
  return { folder, remove: () => rm(folder, { recursive: true, force: true }) };
}

export async function writeFiles(folder, files) {
  for (const [name, contents] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), contents);
  }
}

/** The same numbers in every run. */
function numbers(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function vocabulary(random, size) {
  const consonants = "bcdfghjklmnprstvw";
  const vowels = "aeiou";
  const words = new Set();
  while (words.size < size) {
    let word = "";
    const syllables = 1 + Math.floor(random() * 4);
    for (let i = 0; i < syllables; i += 1) {
      word += consonants[Math.floor(random() * consonants.length)] + vowels[Math.floor(random() * vowels.length)];
      if (random() < 0.3) word += consonants[Math.floor(random() * consonants.length)];
    }
    words.add(word);
  }
  return [...words];
}

/**
 * Invented texts with the shape of a real corpus: few words are frequent and most are rare. Each
 * text has a notice that the others repeat, and lines that the cleaning rules remove.
 */
export function inventedCorpus({ texts, words, subcorpora = ["debates", "letters", "news", "science"] }) {
  const random = numbers(20260101);
  const lexicon = vocabulary(random, 9_000);
  const files = {};
  for (let n = 0; n < texts; n += 1) {
    const lines = ["Invented Archive of Classroom Texts", `https://example.org/texts/${n}`, `Table ${n + 1}`];
    let line = [];
    for (let i = 0; i < words; i += 1) {
      const word = lexicon[Math.floor(lexicon.length ** random()) - 1];
      line.push(line.length === 0 ? word[0].toUpperCase() + word.slice(1) : word);
      if (line.length === 14 || i === words - 1) {
        lines.push(`${line.join(" ")}.`);
        line = [];
      }
    }
    files[`${subcorpora[n % subcorpora.length]}/text-${String(n + 1).padStart(4, "0")}.txt`] = lines.join("\n");
  }
  return files;
}

/**
 * Click a button that asks for files, and give it some. The answer comes when the page has them.
 *
 * With a folder, `setFiles` begins to listen for the `input` event only after it has sent the
 * files. In Firefox the event can come before, and `setFiles` then waits for an event that has
 * passed. Here the page listens before the files are sent, and either answer is enough.
 */
export async function pick(page, button, files, check = async () => undefined) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button.click()]);
  await check(chooser);
  const listening = await chooser.element().evaluateHandle((input) => ({
    taken: new Promise((done) => input.addEventListener("input", () => done(), { once: true })),
  }));
  const set = chooser.setFiles(files);
  const taken = listening.evaluate(({ taken }) => taken);
  // The one that comes second may fail, when the page is closed or left by then.
  for (const answer of [set, taken]) answer.catch(() => undefined);
  await Promise.race([set, taken]);
}

/** Choose a folder on the start screen and create a project with it. */
export async function createProject(page, folder, name) {
  await pick(page, page.locator("#project-create-add-folder"), folder);
  await page.locator("#project-create-form").waitFor({ state: "visible", timeout: 60_000 });
  await page.locator("#project-create-name").fill(name);
  await page.locator("#project-create-language").selectOption("en");
  await page.locator("#confirm-project-create-btn").click();
  await prepared(page);
}

/** Wait until Prepare shows the tokens of the texts. */
export async function prepared(page) {
  await page.locator('#preparation button[data-action="build"]:not([disabled])').waitFor({ timeout: 90_000 });
  await page.locator(".prep-top p").filter({ hasText: /[1-9][\d,]* tokens/ }).waitFor({ timeout: 90_000 });
}

/** Give the pages of a context a view of the storage. A test asks for it, and the application does not. */
export async function watchStorage(context) {
  await context.addInitScript(() => {
    const answer = (request) => new Promise((done, failed) => {
      request.onsuccess = () => done(request.result);
      request.onerror = () => failed(request.error);
    });
    /** The names in the storage that begin like this, in any project. */
    window.storedNames = async (beginning) => {
      const database = await answer(indexedDB.open("corpuswright-app-projects-v1"));
      try {
        const keys = await answer(database.transaction("files").objectStore("files").getAllKeys());
        return keys.map(([, name]) => name).filter((name) => name.startsWith(beginning));
      } finally {
        database.close();
      }
    };
    /** A JSON file of the only project, as the storage has it now. */
    window.storedFile = async (name) => {
      const database = await answer(indexedDB.open("corpuswright-app-projects-v1"));
      try {
        const projects = await answer(database.transaction("projects").objectStore("projects").getAllKeys());
        if (projects.length !== 1) throw new Error(`${projects.length} projects are stored`);
        const row = await answer(database.transaction("files").objectStore("files").get([projects[0], name]));
        return row ? JSON.parse(new TextDecoder().decode(row.bytes)) : null;
      } finally {
        database.close();
      }
    };
    /** Milliseconds from now until the storage has what is expected, or null after the limit. */
    window.storedWithin = async (name, expected, limit) => {
      const start = performance.now();
      for (;;) {
        const contents = JSON.stringify(await window.storedFile(name));
        if (expected.every((part) => contents.includes(part))) return Math.round(performance.now() - start);
        if (performance.now() - start > limit) return null;
        await new Promise((done) => setTimeout(done, 5));
      }
    };
  });
}

/** Words that belong to the inside of the application, and never to a screen. */
export const INTERNAL = /_command|undefined|\bnull\b|NaN|panicked|unreachable|RuntimeError|\bwasm\b/i;

/**
 * How much longer than in an ordinary browser a calculation may take. The Firefox of Playwright
 * runs WebAssembly five to seven times slower than an ordinary Firefox, whose times are those of
 * Chromium.
 */
export const SLOWER = BROWSER === "firefox" ? 8 : 1;

/** Follow the errors that the pages of a context report. */
export function errorsOf(context) {
  const errors = [];
  context.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  context.on("weberror", (error) => errors.push(error.error().message));
  return errors;
}

export async function openPage(context, address, options = {}) {
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(address, options);
  return page;
}

/** No scenario takes longer than this unless something does not end. In milliseconds. */
const LONGEST = 240_000 * (BROWSER === "firefox" ? 4 : 1);

/** Run the scenarios one by one, each with a folder of its own, and say which fail. */
export async function runScenarios(scenarios, chosen) {
  for (const name of chosen.length > 0 ? chosen : Object.keys(scenarios)) {
    const { folder, remove } = await temporaryFolder();
    const start = Date.now();
    let limit;
    console.log(`begins  ${name}`);
    try {
      const times = await Promise.race([
        scenarios[name](folder),
        new Promise((_, failed) => { limit = setTimeout(() => failed(Error(`no end after ${LONGEST / 1000} s`)), LONGEST); }),
      ]);
      console.log(`passed  ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)${times ? ` ${JSON.stringify(times)}` : ""}`);
    } catch (error) {
      process.exitCode = 1;
      console.error(`FAILED  ${name}: ${error.stack ?? error}`);
    } finally {
      clearTimeout(limit);
      await remove();
    }
  }
}

/**
 * End the script when its scenarios are over. A scenario that failed can leave a program that waits
 * for the next command or a browser whose connection never closes, and the script would wait for
 * them without an end. The browser has some seconds to close.
 */
export async function end(browser, server) {
  await Promise.race([browser.close().catch(() => undefined), new Promise((done) => setTimeout(done, 10_000))]);
  server.close();
  process.exit();
}
