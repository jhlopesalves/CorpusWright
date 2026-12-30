/**
 * Project files in the browser application: a project that is carried between browsers and the
 * computer, files that are refused, a storage that is absent, full or cleared, and a lesson from
 * its beginning to its end.
 *
 * Usage: node --experimental-strip-types website/app-files.mjs STAGE_DIR PROJECT_COMMANDS SCREENS_DIR [SCENARIO...]
 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { compressed, projectAtHome, sourcesOf, startComputer, unpack } from "./app-computer.mjs";
import {
  BROWSER, createProject, end, errorsOf, INTERNAL, inventedCorpus, launch, openPage, pick, prepared, runScenarios, serve,
  watchStorage, writeFiles,
} from "./app-harness.mjs";
import { makeDocx, readZip, storeZip } from "./app-zip.mjs";

const [stageArgument, program, screens, ...chosen] = process.argv.slice(2);
if (!screens) throw new Error("Usage: node --experimental-strip-types website/app-files.mjs STAGE_DIR PROJECT_COMMANDS SCREENS_DIR [SCENARIO...]");
await mkdir(screens, { recursive: true });

const SETTINGS = ".corpuswright/prepare-settings.json";
const { server, address } = await serve(resolve(stageArgument));
const browser = await launch();

/** Runs in the page: what the person clicked, by the words on it. */
function countClicks() {
  window.clicked = [];
  document.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    const control = event.target.closest("button, input, select, summary, a");
    window.clicked.push((control?.innerText || control?.id || event.target.id || "elsewhere").trim());
  }, true);
}

/** A person with a browser of their own. A test can put something before the code of the project worker. */
async function visitor(before = "", prepare = async () => undefined, opening = {}) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 820 }, acceptDownloads: true });
  if (before) await context.route(/project-worker[^/]*\.js$/, async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, body: `{${before}}\n${await answer.text()}` });
  });
  await watchStorage(context);
  await context.addInitScript(countClicks);
  await prepare(context);
  return { context, errors: errorsOf(context), page: await openPage(context, address, opening) };
}

const picture = (page, name) => page.screenshot({ path: join(screens, `${name}.png`), animations: "disabled" });
const rule = (page, name) => page.locator(`input[data-field="rule:${name}"]`);
const cleaning = (page) => page.locator("#prep-tab-cleaning").click();
const storageStatus = (page) => page.locator("#browser-storage-status");
const OPEN = { bar: "#menu-open-project", start: "#btn-open-project" };

/** Open a project file with the button of the start screen, or from the menu of the project. */
async function choose(page, path, button = OPEN.start) {
  if (button === OPEN.bar) await page.locator("#app-menu-button").click();
  await pick(page, page.locator(button), path, async (chooser) => {
    assert.equal(await chooser.element().getAttribute("accept"), ".zip");
  });
}

async function opened(page, name) {
  await page.locator("#app-menu-project", { hasText: name }).waitFor({ timeout: 60_000 });
  await page.locator("#welcome-screen").waitFor({ state: "hidden" });
  await prepared(page);
}

async function downloaded(page, button) {
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 120_000 }), button.click()]);
  const path = await file.path();
  return { name: file.suggestedFilename(), path, bytes: new Uint8Array(await readFile(path)) };
}
const fromBar = (page) => downloaded(page, page.getByRole("button", { name: "Download project" }).and(page.locator("#download-project")));

async function closeProject(page) {
  // The menu closes by itself if the project is still being opened.
  await page.locator("#menu-close-project:enabled").waitFor({ state: "attached" });
  // The start screen shows its former list until the new one is ready.
  await page.evaluate(() => {
    const former = document.createElement("i");
    former.id = "former-list";
    document.querySelector("#recent-projects-list").append(former);
  });
  await page.locator("#app-menu-button").click();
  await page.locator("#menu-close-project").click();
  await page.locator("#welcome-screen").waitFor({ state: "visible" });
  await page.locator("#former-list").waitFor({ state: "detached" });
}

const entry = (page, name) => page.locator(".recent-project-row").filter({ hasText: name });
const tokens = async (page) => Number((await page.locator(".prep-top p").textContent()).match(/([\d,]+) tokens/)[1].replace(/,/g, ""));
const storedProjects = (page) => page.evaluate(async () => {
  const names = await window.storedNames(".corpuswright/project.json");
  return names.length;
});
const settingsIn = (bytes) => {
  const [, contents] = [...readZip(bytes)].find(([name]) => name.endsWith(SETTINGS));
  return JSON.parse(new TextDecoder().decode(contents)).cleaning_config;
};
const calm = async (page) => assert.ok(!INTERNAL.test(await page.evaluate(() => document.body.innerText)));

/** The controls that lie over one another or outside the window, in the bar and in the list of projects. */
function overlaps() {
  const shown = (node) => {
    const { width, height } = node.getBoundingClientRect();
    return width > 1 && height > 1 && getComputedStyle(node).visibility !== "hidden";
  };
  const name = (node) => node.id || node.innerText?.trim() || node.className;
  const found = [];
  const compare = (nodes) => {
    const boxes = nodes.filter(shown).map((node) => ({ name: name(node), ...node.getBoundingClientRect().toJSON() }));
    for (const [i, a] of boxes.entries()) {
      if (a.left < -0.5 || a.right > innerWidth + 0.5) found.push(`${a.name} from ${Math.round(a.left)} to ${Math.round(a.right)} of ${innerWidth}`);
      for (const b of boxes.slice(i + 1)) {
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (across > 1 && down > 1) found.push(`${a.name} over ${b.name} by ${Math.round(across)} x ${Math.round(down)}`);
      }
    }
  };
  compare([...document.querySelectorAll(".frame-bar-content :is(.frame-mark, #app-menu-button, #scope-button, .frame-view, .frame-download, .frame-settings, .frame-theme)")]);
  for (const row of document.querySelectorAll(".recent-project-row")) {
    compare([...row.querySelectorAll(".recent-project-name, .recent-project-meta, .recent-project-remove")]);
  }
  return found;
}

/** Look at the present screen in windows of several widths. The answer says where the button has its words. */
async function fits(page, where) {
  const words = [];
  for (const width of [1920, 1366, 1280, 1024, 800, 480]) {
    await page.setViewportSize({ width, height: 820 });
    await page.waitForTimeout(150);
    assert.deepEqual(await page.evaluate(overlaps), [], `${where}, ${width} pixels wide`);
    const button = page.locator("#download-project");
    if (!await button.isVisible()) continue;
    assert.equal(await page.getByRole("button", { name: "Download project" }).and(button).count(), 1, "The button keeps its name");
    if (await button.locator("span").evaluate((span) => span.getBoundingClientRect().width > 1)) words.push(width);
  }
  await page.setViewportSize({ width: 1366, height: 820 });
  return words;
}

/** Make a small project that is kept, and a large one for which there is no room. */
async function noRoom(page, folder, room) {
  await writeFiles(join(folder, "small"), inventedCorpus({ texts: 4, words: 100 }));
  await createProject(page, join(folder, "small"), "Small");
  await closeProject(page);
  await room(false);
  await writeFiles(join(folder, "large"), inventedCorpus({ texts: 40, words: 9_000 }));
  await createProject(page, join(folder, "large"), "Large");
  await storageStatus(page).filter({ hasText: "This project is not being kept. The browser's storage is full." }).waitFor().catch(async () => {
    const seen = await page.evaluate(async () => ({
      said: document.querySelector("#browser-storage-status").textContent,
      stored: (await window.storedNames("sources/")).length,
      ...await navigator.storage.estimate(),
    }));
    throw new Error(`The storage must be full: ${JSON.stringify(seen)}`);
  });
  await cleaning(page);
  await rule(page, "lowercase").click();
  const file = await fromBar(page);
  assert.equal(settingsIn(file.bytes).lowercase, true);
  assert.equal(readZip(file.bytes).size, 40 + 3);
}

/** With room again, everything is stored with no further change. */
async function roomAgain(page, room) {
  await room(true);
  await storageStatus(page).waitFor({ state: "hidden", timeout: 45_000 });
  await page.reload();
  await opened(page, "Large");
  await cleaning(page);
  assert.equal(await rule(page, "lowercase").isChecked(), true);
  assert.equal(await storedProjects(page), 2);
}

const scenarios = {
  /** File decisions travel in the project file, in either direction. */
  async fileDecisions(folder) {
    const home = join(folder, "Portable");
    const texts = {
      "first.txt": "A plain text.",
      "second.html": "<p>An HTML text.</p>",
      "third.docx": makeDocx(["A Word document."]),
    };
    await writeFiles(home, texts);
    const computer = startComputer(program);
    try {
      await computer.call("create_corpus_project_command", { request: { rootPath: home, name: "Portable", language: "en", description: null } });
      await computer.call("fast_import_project_source_files_command", { rootPath: home, paths: Object.keys(texts).map(name => join(home, name)) });
      const original = await computer.call("get_project_files_command", { rootPath: home });
      assert.equal(original.length, 3);
      const first = original.find(({ source }) => source.file_name === "first.txt").source;
      await computer.call("set_project_files_aside_command", { rootPath: home, ids: [first.id], aside: true });
      const shared = join(folder, "Portable.zip");
      await writeFile(shared, await compressed(home, "Portable"));
      const { context, page, errors } = await visitor();
      try {
        await choose(page, shared);
        await opened(page, "Portable");
        // The default rules retain HTML tags: five tokens in the HTML text and three in each of the other texts.
        assert.equal(await tokens(page), 8);
        const files = page.locator("#prep-tab-files"), pane = page.locator("#prep-files-pane");
        const batchStatus = page.locator(".prep-top p");
        await files.click();
        await batchStatus.filter({ hasText: "2 of 3 files ready." }).waitFor();
        assert.match(await pane.locator("li", { hasText: "first.txt" }).innerText(), /Set aside/);
        for (const name of Object.keys(texts)) {
          await pane.locator("li", { hasText: name }).waitFor();
        }
        assert.equal(await page.locator('#preparation [data-action="build"]').isVisible(), false);
        assert.equal(await pane.getByRole("tab", { name: "Trial" }).count(), 0);
        assert.equal(await pane.locator("[data-field^='move:']").count(), 0);
        await page.emulateMedia({ colorScheme: "light" });
        if (!(await page.locator("html").getAttribute("data-theme")).endsWith("-light")) await page.locator("#theme-toggle").click();
        await page.waitForFunction(() => document.documentElement.dataset.theme.endsWith("-light"));
        await picture(page, "files-browser-light");
        await page.locator("#theme-toggle").click();
        await page.waitForFunction(() => document.documentElement.dataset.theme.endsWith("-dark"));
        await picture(page, "files-browser-dark");
        await pane.getByRole("button", { name: "Set batch aside" }).click();
        await batchStatus.filter({ hasText: "0 of 3 files ready." }).waitFor();
        await pane.getByRole("button", { name: "Restore batch" }).waitFor();
        await page.locator("#prep-tab-texts").click();
        assert.equal(await page.locator('#preparation [data-action="build"]').isEnabled(), false);
        await files.click();
        const aside = await fromBar(page);
        const taken = join(folder, "Returned");
        await unpack(taken, readZip(aside.bytes));
        const root = [...readZip(aside.bytes).keys()].find(name => name.endsWith(".corpuswright/project.json"))
          .slice(0, -".corpuswright/project.json".length);
        const returned = join(taken, root);
        await computer.call("open_corpus_project_command", { path: returned });
        const decided = await computer.call("get_project_files_command", { rootPath: returned });
        assert.equal(decided.length, 3);
        assert.ok(decided.every(({ source }) => source.file_intake?.set_aside));
        await pane.getByRole("button", { name: "Restore batch" }).click();
        await batchStatus.filter({ hasText: "3 of 3 files ready." }).waitFor();
        await page.locator("#prep-tab-texts").click();
        await prepared(page);
        assert.equal(await tokens(page), 11);
        await closeProject(page);
        await entry(page, "Portable").locator(".recent-project-open").click();
        await opened(page, "Portable");
        await files.click();
        await batchStatus.filter({ hasText: "3 of 3 files ready." }).waitFor();
        assert.deepEqual(errors, []);
        return { files: 3, restoredTokens: 11 };
      } finally { await context.close(); }
    } finally { computer.stop(); }
  },

  /** A desktop project can have plain files waiting for extraction in a mixed batch. */
  async pendingFiles(folder) {
    const home = join(folder, "Pending");
    const texts = { "first.txt": "A plain text.", "second.html": "<p>An HTML text.</p>" };
    await writeFiles(home, texts);
    const computer = startComputer(program);
    try {
      await computer.call("create_corpus_project_command", { request: { rootPath: home, name: "Pending", language: "en", description: null } });
      await computer.call("fast_import_project_source_files_command", { rootPath: home, paths: Object.keys(texts).map(name => join(home, name)) });
      const shared = join(folder, "Pending.zip");
      // Represent the same stored decision as the native Files registration step, with one
      // supported file still waiting for extraction (the PDF itself is not portable).
      await writeFile(shared, await compressed(home, "Pending", entry => {
        if (!entry.name.endsWith(".corpuswright/sources.json")) return entry;
        const manifest = JSON.parse(new TextDecoder().decode(entry.content));
        const pending = manifest.sources.find(source => source.file_name === "second.html");
        pending.status = "unprocessed";
        pending.file_intake = { awaiting_extraction: true, set_aside: false, accepted_profile: null, suspended_exclusion: null };
        return { ...entry, content: new TextEncoder().encode(JSON.stringify(manifest)) };
      }));
      const { context, page, errors } = await visitor();
      try {
        await choose(page, shared);
        await opened(page, "Pending");
        assert.equal(await tokens(page), 3);
        const files = page.locator("#prep-tab-files");
        await files.click();
        const extract = page.locator('#preparation [data-action="build"]');
        await extract.filter({ hasText: "Extract 1 file" }).waitFor();
        assert.equal(await page.locator("#prep-files-pane").getByRole("tab", { name: "Trial" }).count(), 0);
        await extract.click();
        await extract.waitFor({ state: "hidden" });
        await page.locator("#prep-tab-texts").click();
        await prepared(page);
        assert.equal(await tokens(page), 8);
        assert.deepEqual(errors, []);
        return { pending: 1, restoredTokens: 8 };
      } finally { await context.close(); }
    } finally { computer.stop(); }
  },

  /** The list of projects comes after the page, and no button moves while it can be pressed. */
  async start(folder) {
    let letGo;
    const held = new Promise((done) => { letGo = done; });
    const { context, page, errors } = await visitor("", (context) => context.route(/project-worker[^/]*\.js$/, async (route) => {
      await held;
      await route.continue();
      // In Firefox a page is not loaded before the scripts of its workers are, and this one is held.
    }), { waitUntil: "domcontentloaded" });
    const button = page.locator(OPEN.start);
    const folderButton = page.locator("#project-create-add-folder");
    const before = await folderButton.boundingBox();
    assert.equal(await button.isVisible(), false, "The button waits for the list above it");
    letGo();
    await button.waitFor();
    assert.equal(await page.locator("#recent-projects-list").innerText(), "No projects in this browser.");
    assert.deepEqual(await folderButton.boundingBox(), before);
    await writeFiles(folder, inventedCorpus({ texts: 4, words: 200 }));
    await createProject(page, folder, "In the list");
    await closeProject(page);
    await entry(page, "In the list").waitFor();
    assert.equal(await button.isVisible(), true);
    assert.deepEqual(errors, []);
    await context.close();
  },

  /** From one browser to another, from the bar and from the start screen, and a project that is removed. */
  async carries(folder) {
    const one = await visitor();
    await writeFiles(folder, inventedCorpus({ texts: 12, words: 300, subcorpora: ["notícias/manhã", "ação"] }));
    await createProject(one.page, folder, "Línguas: um");
    await cleaning(one.page);
    // The download has the decisions made just before it.
    for (const name of ["lowercase", "remove_url_only_lines"]) await rule(one.page, name).click();
    const file = await fromBar(one.page);
    assert.equal(file.name, "Línguas_ um.zip");
    assert.equal(settingsIn(file.bytes).lowercase, true);
    assert.equal(settingsIn(file.bytes).remove_url_only_lines, true);
    assert.ok(!Buffer.from(JSON.stringify([...readZip(file.bytes)].filter(([name]) => name.includes(".corpuswright"))
      .map(([, contents]) => new TextDecoder().decode(contents)))).includes("/projects/"), "The paths are those inside the project");
    await one.page.locator("#status-bar", { hasText: "Project written to Línguas_ um.zip" }).waitFor();
    await one.page.waitForFunction(() => !/Evaluating|Updating/.test(document.querySelector("#preparation").innerText), null, { timeout: 60_000 });
    const expected = await tokens(one.page);
    await picture(one.page, "c1-download-in-the-bar");
    const words = { prepare: await fits(one.page, "Prepare") };
    await one.page.locator('button[data-action="build"]').click();
    await one.page.locator("#status-bar", { hasText: "Analysis built from processed text" }).waitFor({ timeout: 60_000 });
    await one.page.locator('[data-view="words"]').click();
    await one.page.locator("#scope-button").waitFor();
    words.words = await fits(one.page, "Words");

    // The start screen has the project, its date and its size. Its file is the same.
    await closeProject(one.page);
    assert.equal(await one.page.locator("#download-project").isVisible(), false);
    assert.match(await entry(one.page, "Línguas: um").locator(".recent-project-meta").innerText(), /^\d+ \w+ \d{4}, \d\d:\d\d, \d+ KB$/);
    const again = await downloaded(one.page, entry(one.page, "Línguas: um").getByRole("button", { name: "Download project" }));
    assert.deepEqual([...readZip(again.bytes)], [...readZip(file.bytes)]);

    const other = await visitor();
    await choose(other.page, file.path);
    await opened(other.page, "Línguas: um");
    await other.page.waitForFunction(() => !/Evaluating|Updating/.test(document.querySelector("#preparation").innerText), null, { timeout: 60_000 });
    assert.equal(await tokens(other.page), expected);
    await cleaning(other.page);
    assert.equal(await rule(other.page, "lowercase").isChecked(), true);
    await other.page.reload();
    await opened(other.page, "Línguas: um");
    // The same file again is another project, opened from the menu.
    await choose(other.page, file.path, OPEN.bar);
    await other.page.waitForFunction(async () => (await window.storedNames(".corpuswright/project.json")).length === 2);
    await prepared(other.page);
    await closeProject(other.page);
    assert.equal(await other.page.locator(".recent-project-row").count(), 2);
    await picture(other.page, "c2-projects-in-this-browser");
    await fits(other.page, "The start screen");
    // Everything that belongs to a removed project goes with it.
    for (let left = 1; left >= 0; left -= 1) {
      await other.page.getByRole("button", { name: "Remove from this browser" }).first().click();
      await other.page.getByRole("button", { name: "Remove project" }).click();
      await other.page.waitForFunction((left) => document.querySelectorAll(".recent-project-row").length === left, left);
    }
    assert.deepEqual(await other.page.evaluate(() => window.storedNames("")), []);
    assert.deepEqual(await other.page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("unfinished"))), []);
    assert.deepEqual([...one.errors, ...other.errors], []);
    return { downloadWithWords: words };
  },

  /** Files that are damaged or hostile, while another project is open. */
  async refusals(folder) {
    const { page, errors } = await visitor();
    await writeFiles(join(folder, "corpus"), inventedCorpus({ texts: 4, words: 200 }));
    await createProject(page, join(folder, "corpus"), "Present");
    const present = page.url();
    const good = await fromBar(page);
    const files = [...readZip(good.bytes)].map(([name, content]) => ({ name, content }));
    const texts = files.filter(({ name }) => name.endsWith(".txt"));
    const changed = (change) => storeZip(files.map((file) => change(file) || file));
    const text = texts[0].name;
    const inside = text.replace("Present/", "");
    const damaged = "The file is damaged, or it is not a .zip file.";
    const sources = JSON.parse(new TextDecoder().decode(files.find(({ name }) => name.endsWith("sources.json")).content));
    const many = Array.from({ length: 5_001 }, (_, n) => ({ ...sources.sources[0], id: `source_${n}`, path: `sources/${n}.txt`, file_name: `${n}.txt` }));
    const zeros = new Uint8Array(40_000_000);

    const times = {};
    for (const [name, bytes, reason] of [
      ["no .zip file", Buffer.from("A text."), damaged],
      ["cut", good.bytes.slice(0, good.bytes.length / 2), damaged],
      ["without a project", storeZip([{ name: "a.txt", content: "A text." }]), "The file does not contain a CorpusWright project."],
      ["two projects", storeZip([...files, { name: "B/.corpuswright/project.json", content: "{}" }]), "The file contains more than one project."],
      ["a path above", storeZip([...files, { name: "../../above.txt", content: "x" }]), "The file contains a path outside the project: ../../above.txt"],
      ["an absolute path", storeZip([...files, { name: "/etc/passwd", content: "x" }]), "The file contains a path outside the project: /etc/passwd"],
      ["a drive", storeZip([...files, { name: "C:\\a.txt", content: "x" }]), "The file contains a path outside the project: C:\\a.txt"],
      ["a text missing", storeZip(files.filter((file) => file.name !== text)), `A text of the project is not in the file: ${inside.split("/").pop()}.`],
      ["40 MB in 40 KB", changed((file) => file.name === text && { ...file, content: zeros, deflated: true }),
        "The project exceeds the limit of 30 MB or 5,000 files: 4 files, 40.1 MB."],
      ["40 MB that says 10 bytes", changed((file) => file.name === text && { ...file, content: zeros, deflated: true, size: 10 }), `${inside} is damaged in the file.`],
      ["5,001 texts", storeZip([
        ...files.filter(({ name }) => name.endsWith("project.json")),
        { name: "Present/.corpuswright/sources.json", content: JSON.stringify({ ...sources, sources: many }) },
        ...many.map(({ path }) => ({ name: `Present/${path}`, content: "word" })),
      ]), "The project exceeds the limit of 30 MB or 5,000 files: 5,001 files, 0.1 MB."],
      ["50,001 files", storeZip([...files, ...Array.from({ length: 50_001 }, (_, n) => ({ name: `Present/x/${n}`, content: "" }))]), "The .zip file exceeds the limit of 50,000 files."],
      ["records damaged", changed((file) => file.name.endsWith("sources.json") && { ...file, content: "{" }), ".corpuswright/sources.json is damaged:"],
    ]) {
      const path = join(folder, "refused.zip");
      await writeFile(path, bytes);
      await page.evaluate(() => { document.querySelector("#status-bar").textContent = ""; });
      const start = Date.now();
      await choose(page, path, OPEN.bar);
      await page.locator("#status-bar", { hasText: reason }).waitFor({ timeout: 60_000 }).catch(async () => {
        throw new Error(`${name}: “${await page.locator("#status-bar").textContent()}” instead of “${reason}”`);
      });
      times[name] = Date.now() - start;
      assert.equal(page.url(), present, `${name}: the present project must stay`);
      assert.equal(await page.locator("#welcome-screen").isVisible(), false);
      assert.equal(await storedProjects(page), 1);
    }
    await picture(page, "c3-file-refused");
    // The present project goes on, and a good file opens after all of them.
    await cleaning(page);
    await rule(page, "lowercase").click();
    await page.waitForFunction(async (name) => JSON.stringify(await window.storedFile(name)).includes('"lowercase":true'), SETTINGS);
    await choose(page, good.path, OPEN.bar);
    await page.waitForFunction((present) => location.href !== present, present);
    await prepared(page);
    await cleaning(page);
    assert.equal(await rule(page, "lowercase").isChecked(), false, "The file is from before the rule");
    await calm(page);
    assert.deepEqual(errors, []);
    return times;
  },

  /** Without a storage the application works in memory, says so, and gives the project as a file. */
  async absent(folder) {
    const { page, errors } = await visitor('Object.defineProperty(self, "indexedDB", { value: undefined });');
    const said = "This project is not being kept. The browser has no storage available.";
    await page.getByText("The browser has no storage available. New projects are not kept.").waitFor();
    await picture(page, "c4-no-storage-start");
    await writeFiles(folder, inventedCorpus({ texts: 6, words: 200 }));
    await createProject(page, folder, "In memory");
    await storageStatus(page).filter({ hasText: said }).waitFor();
    await cleaning(page);
    await rule(page, "lowercase").click();
    await page.locator('button[data-action="build"]').click();
    await page.locator("#status-bar", { hasText: "Analysis built from processed text: 6 texts" }).waitFor({ timeout: 60_000 });
    await page.locator('[data-view="words"]').click();
    assert.equal(await storageStatus(page).isVisible(), true);
    await picture(page, "c5-not-kept");
    const file = await fromBar(page);
    assert.equal(settingsIn(file.bytes).lowercase, true);
    // The project is in the list as long as the page is open.
    await closeProject(page);
    assert.match(await entry(page, "In memory").innerText(), /not kept in this browser/);
    await entry(page, "In memory").locator(".recent-project-open").click();
    await opened(page, "In memory");
    await cleaning(page);
    assert.equal(await rule(page, "lowercase").isChecked(), true);
    await page.reload();
    await page.locator(".recent-projects-empty").waitFor();
    await choose(page, file.path);
    await opened(page, "In memory");
    await storageStatus(page).filter({ hasText: said }).waitFor();
    assert.deepEqual(errors, []);
  },

  /** A project that has no room in the storage, which refuses it as a full one does. */
  async full(folder) {
    const { page, errors } = await visitor(`const put = IDBObjectStore.prototype.put; let full = false;
      new BroadcastChannel("full").onmessage = ({ data }) => { full = data; };
      IDBObjectStore.prototype.put = function (...args) {
        if (full) throw new DOMException("Refused by the test", "QuotaExceededError");
        return put.apply(this, args);
      };`);
    const room = (some) => page.evaluate((full) => new Promise((done) => {
      new BroadcastChannel("full").postMessage(full);
      setTimeout(done, 100);
    }), !some);
    await noRoom(page, folder, room);
    await picture(page, "c6-storage-full");
    await roomAgain(page, room);
    assert.deepEqual(errors, []);
  },

  /** The same with a real limit, which only Chromium lets a test set. */
  async limit(folder) {
    if (BROWSER !== "chromium") return { left: "no limit can be set in this browser" };
    const { origin } = new URL(address);
    let session;
    const set = (bytes) => session.send("Storage.overrideQuotaForOrigin", { origin, ...(bytes === null ? {} : { quotaSize: bytes }) });
    // Chromium remembers for some time how much room there was, so the limit is there from the
    // beginning. It lasts as long as the session.
    const { page, errors } = await visitor("", async (context) => {
      session = await context.newCDPSession(await context.newPage());
      await set(1_000_000);
    });
    await noRoom(page, folder, async () => undefined);
    const { quota, usage } = await page.evaluate(() => navigator.storage.estimate());
    await roomAgain(page, () => set(null));
    assert.deepEqual(errors, []);
    return { quota, usage };
  },

  /** The data of the browser is cleared while a project is open. */
  async cleared(folder) {
    const { context, page, errors } = await visitor();
    await writeFiles(folder, inventedCorpus({ texts: 6, words: 200 }));
    await createProject(page, folder, "Cleared");
    if (BROWSER === "chromium") {
      const session = await context.newCDPSession(page);
      await session.send("Storage.clearDataForOrigin", { origin: new URL(address).origin, storageTypes: "indexeddb,local_storage" });
    } else {
      await page.evaluate(() => new Promise((done, failed) => {
        const request = indexedDB.deleteDatabase("corpuswright-app-projects-v1");
        request.onsuccess = done;
        request.onerror = failed;
      }));
    }
    const start = Date.now();
    await storageStatus(page).filter({ hasText: "This project is not being kept. The browser's data was cleared." }).waitFor();
    const noticed = Date.now() - start;
    // The work goes on, and nothing of it is written again.
    await cleaning(page);
    await rule(page, "lowercase").click();
    const file = await fromBar(page);
    assert.equal(settingsIn(file.bytes).lowercase, true);
    await picture(page, "c7-data-cleared");
    await page.waitForTimeout(1_500);
    assert.deepEqual(await page.evaluate(() => window.storedNames("")), []);
    await closeProject(page);
    assert.match(await entry(page, "Cleared").innerText(), /not kept in this browser/);
    await entry(page, "Cleared").locator(".recent-project-open").click();
    await opened(page, "Cleared");
    // The file brings it back into the storage.
    await choose(page, file.path, OPEN.bar);
    await storageStatus(page).waitFor({ state: "hidden" });
    await page.waitForFunction(async () => (await window.storedNames(".corpuswright/project.json")).length === 1);
    assert.deepEqual(errors, []);
    return { noticed };
  },

  /** A project near the limit, and an opening that is cancelled. */
  async large(folder) {
    const computer = startComputer(program);
    const home = join(folder, "Large");
    const texts = inventedCorpus({ texts: 500, words: 7_500 });
    await writeFiles(home, texts);
    await computer.call("create_corpus_project_command", { request: { rootPath: home, name: "Large", language: "en", description: null } });
    await computer.call("fast_import_project_source_files_command", { rootPath: home, paths: Object.keys(texts).map((name) => join(home, name)) });
    computer.stop();
    const path = join(folder, "Large.zip");
    await writeFile(path, await compressed(home, "Large"));
    const megabytes = Object.values(texts).reduce((sum, text) => sum + text.length, 0) / 1e6;

    const slow = await visitor(`const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (...args) { setTimeout(() => post.apply(this, args), 150); };`);
    await choose(slow.page, path);
    const row = slow.page.locator("#browser-work").filter({ hasText: "Opening project file" });
    await row.locator("span", { hasText: /^\d+ of 500$/ }).waitFor();
    await picture(slow.page, "c8-opening");
    await row.getByRole("button", { name: "Cancel: Opening project file" }).click();
    await slow.page.locator("#welcome-status", { hasText: "Open project cancelled." }).waitFor();
    assert.equal(await row.isVisible(), false);
    assert.deepEqual(await slow.page.evaluate(() => window.storedNames("")), []);
    assert.equal(await slow.page.locator(".recent-project-row").count(), 0);
    await slow.context.close();

    const { page, errors } = await visitor();
    const begin = Date.now();
    await choose(page, path);
    await page.locator("#status-bar", { hasText: "Project opened: Large" }).waitFor({ timeout: 120_000 });
    const opening = Date.now() - begin;
    await page.waitForFunction(async () => (await window.storedNames("sources/")).length === 500, null, { timeout: 60_000 });
    const before = Date.now();
    const file = await fromBar(page);
    const download = Date.now() - before;
    assert.equal(readZip(file.bytes).size, 500 + 2);
    assert.deepEqual([...slow.errors, ...errors], []);
    return { megabytes: Number(megabytes.toFixed(1)), opening, download, file: file.bytes.length };
  },

  /**
   * The teacher prepares a project at home in the desktop application and puts its compressed folder
   * on the shared drive. Thirty students open it, each in a browser of their own, and one of them
   * gives the teacher a file back.
   */
  async lesson(folder) {
    const computer = startComputer(program);
    const home = join(folder, "Línguas");
    await projectAtHome(computer, home);
    const settings = await computer.call("read_prepare_settings_command", { rootPath: home });
    const { digest } = await computer.call("read_prepare_exclusions_command", { rootPath: home, cleaningConfig: settings });
    const { corpusVersion } = await computer.call("load_project_source_records_command", { rootPath: home });
    const { totalTokens } = await computer.call("build_analysis_corpus_command", {
      request: { indices: null, corpusVersion, buildSignature: "home", cleaningConfig: { ...settings, prepare_exclusions_digest: digest } },
    });
    const shared = join(folder, "Línguas.zip");
    await writeFile(shared, await compressed(home, "Línguas"));

    const STUDENTS = BROWSER === "chromium" ? 30 : 6;
    const times = [];
    let clicks;
    const student = async (number) => {
      const { context, page, errors } = await visitor();
      if (number === 1) await picture(page, "l1-start");
      const start = Date.now();
      await choose(page, shared);
      await opened(page, "Línguas de São Paulo");
      times.push(Date.now() - start);
      if (number === 1) await picture(page, "l2-prepare");
      await page.locator('button[data-action="build"]').click();
      await page.locator("#status-bar", { hasText: "Analysis built from processed text: 5 texts" }).waitFor({ timeout: 60_000 });
      await page.locator('[data-view="words"]').click();
      await page.locator("#words-view").getByText("coleção", { exact: true }).first().waitFor();
      if (number === 1) await picture(page, "l3-words");
      const now = await page.evaluate(() => window.clicked);
      clicks ??= now;
      assert.deepEqual(now, clicks, "Every student clicks the same");
      await page.locator('[data-view="prepare"]').click();
      await page.waitForFunction((expected) => {
        const shown = document.querySelector(".prep-top p").textContent.match(/([\d,]+) tokens/)?.[1];
        return Number(shown?.replace(/,/g, "")) === expected;
      }, totalTokens);
      await cleaning(page);
      assert.equal(await rule(page, "lowercase").isChecked(), true);
      assert.deepEqual(errors, []);
      if (number > 1) { await context.close(); return null; }
      // One student goes on, and gives the project back.
      await rule(page, "remove_url_only_lines").click();
      const file = await fromBar(page);
      await context.close();
      return file;
    };
    let back;
    for (let first = 1; first <= STUDENTS; first += 5) {
      const group = Array.from({ length: Math.min(5, STUDENTS - first + 1) }, (_, n) => student(first + n));
      back = (await Promise.all(group)).find(Boolean) ?? back;
    }
    assert.equal(back.name, "Línguas de São Paulo.zip");
    await unpack(join(folder, "back"), readZip(back.bytes));
    const returned = join(folder, "back", "Línguas de São Paulo");
    assert.equal((await computer.call("open_corpus_project_command", { path: returned })).name, "Línguas de São Paulo");
    const theirs = await computer.call("read_prepare_settings_command", { rootPath: returned });
    assert.deepEqual([theirs.lowercase, theirs.remove_url_only_lines], [true, true]);
    assert.equal((await sourcesOf(computer, returned)).length, 5);
    computer.stop();
    times.sort((a, b) => a - b);
    return { students: STUDENTS, clicks, tokens: totalTokens, opening: { median: times[times.length >> 1], longest: times.at(-1) } };
  },
};

await runScenarios(scenarios, chosen);
await end(browser, server);
