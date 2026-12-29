/**
 * The long work of the browser application: that it shows how far it is, that it can be left with
 * nothing changed, that a click is answered during it, what an export has, and that a project is
 * whole after a browser that ends in the middle of a write.
 *
 * Usage: node website/app-work.mjs STAGE_DIR [SCENARIO...]
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  BROWSER, browserType, createProject, errorsOf, INTERNAL, inventedCorpus, launch, launchOptions, openPage, pick, prepared,
  runScenarios, serve, SLOWER, temporaryFolder, watchStorage, writeFiles,
} from "./app-harness.mjs";
import { readZip } from "./app-zip.mjs";

const [stageArgument, ...chosen] = process.argv.slice(2);
if (!stageArgument) throw new Error("Usage: node website/app-work.mjs STAGE_DIR [SCENARIO...]");

const SETTINGS = ".corpuswright/prepare-settings.json";
const EXCLUSIONS = ".corpuswright/prepare-exclusions.json";
/** The longest wait for an answer on the screen. In milliseconds. */
const ANSWERED_WITHIN = 100;
/** The next command after a cancelled one is done within this time. */
const NEXT_WITHIN = 500 * SLOWER;

const { server, address } = await serve(resolve(stageArgument));
let browser = null;

/** The Firefox of the tests says when it stops to collect memory. The driver writes it down, with the time. */
const BROWSER_LOG = join(tmpdir(), `cw-browser-${process.pid}.log`);
if (BROWSER === "firefox") {
  Object.assign(process.env, { DEBUG: "pw:browser", DEBUG_FILE: BROWSER_LOG });
  launchOptions.env = { ...process.env, MOZ_GCTIMER: "stderr", MOZ_CCTIMER: "stderr" };
}
/** Its stops of 50 ms or more, the longest first. */
function collections() {
  let log = "";
  try { log = readFileSync(BROWSER_LOG, "utf8"); } catch { /* Nothing was written. */ }
  return log.split("\n").map((line) => ({ line: line.trim().slice(0, 200), ms: Number(line.match(/pause\D{0,12}([\d.]+) ?ms/i)?.[1]) }))
    .filter(({ ms }) => ms >= 50).sort((a, b) => b.ms - a.ms).slice(0, 6).map(({ line }) => line);
}

/** With `slowly`, each slice of an import is followed by a pause, or it ends before anybody could leave it. */
async function visitor({ slowly = false } = {}) {
  browser ??= await launch();
  const context = await browser.newContext({ viewport: { width: 1366, height: 820 }, acceptDownloads: true });
  if (slowly) await context.route(/project-worker[^/]*\.js$/, async (route) => {
    const answer = await route.fetch();
    const pausing = `{ const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (...args) { setTimeout(() => post.apply(this, args), 150); }; }\n`;
    await route.fulfill({ response: answer, body: pausing + await answer.text() });
  });
  await watchStorage(context);
  await context.addInitScript(watchAnswers);
  return { context, errors: errorsOf(context), page: await openPage(context, address) };
}

/** Runs in the page: how long the screen takes to answer, and how long the page answers nothing. */
function watchAnswers() {
  let last = performance.now();
  let longest = 0;
  let until = 0;
  // As a click does, this goes before the timers and the messages that wait.
  const beat = () => {
    const now = performance.now();
    if (now - last > longest) { longest = now - last; until = Date.now(); }
    last = now;
    scheduler.postTask(beat, { priority: "user-blocking", delay: 4 });
  };
  beat();
  // The time in which the browser hands over thousands of files is not of the application.
  document.addEventListener("change", ({ target }) => {
    if (target.type === "file") { longest = 0; last = performance.now(); }
  }, true);
  /** The longest time without an answer to anything, since the last question. */
  window.longestSilence = () => {
    const answer = { ms: Math.round(longest), until: new Date(until).toISOString() };
    longest = 0;
    return answer;
  };
  // Chromium says what the page did in a time without an answer.
  const slow = [];
  try {
    new PerformanceObserver((list) => {
      for (const { duration, scripts } of list.getEntries()) {
        if (duration > 80) slow.push(`${Math.round(duration)} ms: ${scripts.map((script) => `${Math.round(script.duration)} ms in ${script.invoker} at ${script.sourceURL.split("/").pop()}:${script.sourceCharPosition}, ${Math.round(script.forcedStyleAndLayoutDuration)} ms of layout`).join("; ")}`);
      }
    }).observe({ type: "long-animation-frame" });
  } catch { /* Other browsers do not say it. */ }
  window.slowFrames = () => slow.splice(0);
  const painted = () => new Promise((done) => requestAnimationFrame(() => {
    const channel = new MessageChannel();
    channel.port1.onmessage = done;
    channel.port2.postMessage(null);
  }));
  /** Milliseconds from a click until the screen shows something else. */
  window.answered = async (selector) => {
    const target = document.querySelector(selector);
    if (!target) throw new Error(`There is no ${selector}`);
    if (target.disabled) throw new Error(`${selector} is disabled`);
    let changed = false;
    const observer = new MutationObserver(() => { changed = true; });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const box = target.type === "checkbox" ? target.checked : null;
    const start = performance.now();
    target.click();
    changed ||= box !== null && target.checked !== box;
    do await painted(); while (!changed && performance.now() - start < 5_000);
    observer.disconnect();
    if (!changed) throw new Error(`Nothing answers ${selector}`);
    return Math.round(performance.now() - start);
  };
}

const rule = (name) => `input[data-field="rule:${name}"]`;
const ALL = '#preparation [data-action="bulk:sentence_fragment"]';
const state = (page) => page.locator("#status-bar");
const row = (page, name) => page.locator("#browser-work").filter({ hasText: name });
const calm = (page) => page.waitForFunction(
  () => !/Scanning|Extracting|Updating/.test(document.querySelector(".prep-top small").textContent), null, { timeout: 240_000 });
const counted = async (page) => {
  await calm(page);
  await page.waitForFunction(() => !/Evaluating rules/.test(document.querySelector("#file-list").textContent), null, { timeout: 240_000 });
};
const click = (page, selector) => page.evaluate((selector) => document.querySelector(selector).click(), selector);

const chooseFolder = (page, folder) => pick(page, page.locator("#project-create-add-folder"), folder);

/** Milliseconds until the browser has a file that the application gives. */
async function downloaded(page, begin) {
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 120_000 }), begin()]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

async function menu(page, item) {
  await page.locator("#app-menu-button").click();
  await page.locator(item).click();
}

const scenarios = {
  /** Every long work is left once, in the middle, and what comes next is answered at once. */
  async cancels(folder) {
    const { errors, page } = await visitor({ slowly: true });
    // Opening files is short, and needs as many as there can be.
    const large = join(folder, "large");
    const texts = join(folder, "texts");
    await writeFiles(large, inventedCorpus({ texts: 4_900, words: 870 }));
    await writeFiles(texts, inventedCorpus({ texts: 500, words: 4_000 }));
    const times = {};
    const next = (name, milliseconds) => {
      times[name] = milliseconds;
      assert.ok(milliseconds <= NEXT_WITHIN, `${name}: ${milliseconds} ms, and the limit is ${NEXT_WITHIN} ms`);
    };
    /** Leave the work in this row as soon as it shows a number, and say what it showed. */
    const leave = async (name) => {
      await row(page, name).locator("progress").waitFor({ state: "attached" });
      return page.evaluate(async () => {
        const work = document.querySelector("#browser-work");
        while (!/[1-9]\d* of \d/.test(work.textContent)) await new Promise((done) => setTimeout(done, 1));
        const shown = work.querySelector("span").textContent;
        work.querySelector("button").click();
        return shown;
      });
    };
    const projects = () => page.evaluate(() => new Promise((done, failed) => {
      const request = indexedDB.open("corpuswright-app-projects-v1");
      request.onerror = () => failed(request.error);
      request.onsuccess = () => {
        const count = request.result.transaction("projects").objectStore("projects").count();
        count.onsuccess = () => { request.result.close(); done(count.result); };
      };
    }));

    // Opening the files, and bringing them into a project.
    await chooseFolder(page, large);
    times.opening = await leave("Opening files");
    await page.locator("#project-create-add-folder:not([disabled])").waitFor({ timeout: NEXT_WITHIN });
    assert.equal(await page.locator("#project-create-form").isVisible(), false);
    await chooseFolder(page, large);
    await page.locator("#project-create-form").waitFor({ state: "visible", timeout: 60_000 });
    await page.locator("#project-create-name").fill("Cancelled");
    await page.locator("#project-create-language").selectOption("en");
    await page.locator("#confirm-project-create-btn").click();
    times.adding = await leave("Adding files to the project");
    await page.getByText("Project creation cancelled.").first().waitFor({ timeout: NEXT_WITHIN });
    assert.equal(await projects(), 0, "A project that was cancelled must not be in the browser");
    assert.equal(await page.locator("#project-create-name").inputValue(), "Cancelled");
    let start = Date.now();
    await page.locator("#confirm-project-create-btn").click();
    await page.locator("#prep-tab-cleaning").waitFor({ timeout: 60_000 });
    times.createdAfterCancel = Date.now() - start;
    await page.waitForFunction(() => document.querySelector("#prep-tab-texts small").textContent === "4,900");

    // The rest with a corpus of the usual size.
    await menu(page, "#menu-close-project");
    await page.locator("#welcome-screen").waitFor({ state: "visible" });
    await chooseFolder(page, texts);
    await page.locator("#project-create-form").waitFor({ state: "visible", timeout: 60_000 });
    await page.locator("#project-create-name").fill("Cancelled");
    await page.locator("#project-create-language").selectOption("en");
    await page.locator("#confirm-project-create-btn").click();

    // The repeated passages, before there are any.
    const stop = page.locator('#preparation [data-action="stop-scan"]');
    await stop.waitFor();
    await page.waitForFunction(() => /Scanning.*[1-9]\d* of/.test(document.querySelector(".prep-top small").textContent), null, { timeout: 60_000 });
    times.passages = (await page.locator(".prep-top small span").textContent()).match(/Scanning[^.]*/)[0];
    await page.locator("#prep-tab-repeated").click();
    await click(page, '#preparation [data-action="stop-scan"]');
    start = Date.now();
    await page.locator("#preparation").getByText("The repeated passages have not been scanned.").waitFor({ timeout: NEXT_WITHIN });
    assert.equal(await stop.isVisible(), false);
    next("passagesLeft", Date.now() - start);
    assert.equal(await page.locator("#preparation .prep-alert").isVisible(), false, "A cancelled scan is not an error");
    await page.getByRole("button", { name: "Scan the texts" }).click();
    await page.locator(ALL).first().waitFor({ timeout: 120_000 });
    await counted(page);

    // Another scan leaves the passages that were there.
    const passages = await page.locator("#file-list").innerText();
    const minimum = await page.locator('[data-field="minimum"]').inputValue();
    await page.locator('[data-field="minimum"]').fill("4");
    await stop.waitFor();
    await click(page, '#preparation [data-action="stop-scan"]');
    await stop.waitFor({ state: "hidden" });
    await page.waitForFunction((minimum) => document.querySelector('[data-field="minimum"]').value === minimum, minimum, { timeout: NEXT_WITHIN });
    await calm(page);
    assert.equal(await page.locator("#file-list").innerText(), passages);

    // An analysis, first without one before it.
    const build = async () => {
      await page.locator("#preparation button[data-action=build]").click();
      await page.waitForFunction(() => /[1-9]\d* of/.test(document.querySelector("#corpus-view .corpus-unbuilt")?.textContent ?? ""), null, { timeout: 60_000 });
      return page.evaluate(async () => {
        const panel = document.querySelector("#corpus-view .corpus-unbuilt");
        const shown = panel.innerText.replace(/\s+/g, " ");
        const start = performance.now();
        [...panel.querySelectorAll("button")].find(({ textContent }) => textContent === "Cancel").click();
        while (document.querySelector("#status-bar").textContent !== "Analysis corpus build cancelled.") await new Promise((done) => setTimeout(done, 1));
        return { shown, milliseconds: Math.round(performance.now() - start) };
      });
    };
    let left = await build();
    times.building = left.shown;
    next("buildLeft", left.milliseconds);
    await page.locator("#corpus-view").getByRole("heading", { name: "Analysis not built" }).waitFor();
    // Once the analysis is said to be built, the views in the bar stay where they are.
    const places = () => page.evaluate(() => [...document.querySelectorAll("#view-navigation [data-view]")].map((view) => Math.round(view.getBoundingClientRect().left)));
    await page.evaluate(() => {
      const status = document.querySelector("#status-bar");
      window.placesWhenBuilt = null;
      new MutationObserver(() => {
        if (!status.textContent.startsWith("Analysis built")) return;
        window.placesWhenBuilt ??= [...document.querySelectorAll("#view-navigation [data-view]")].map((view) => Math.round(view.getBoundingClientRect().left));
      }).observe(status, { childList: true, characterData: true, subtree: true });
    });
    start = Date.now();
    await page.locator("#corpus-view").getByRole("button", { name: "Build analysis" }).click();
    await state(page).filter({ hasText: "Analysis built from processed text: 500 texts" }).waitFor({ timeout: 120_000 });
    times.buildAfterCancel = Date.now() - start;
    await page.locator('[data-view="words"]').click();
    const words = page.locator("#words-view tr, #words-view [role=row]");
    await words.nth(5).waitFor();
    const former = await words.allInnerTexts();
    assert.equal(await page.locator("#scope-button").isVisible(), true);
    assert.deepEqual(await page.evaluate(() => window.placesWhenBuilt), await places(), "The views in the bar moved after the build");

    // Then with one, which stays.
    await page.locator('[data-view="prepare"]').click();
    await page.locator("#prep-tab-cleaning").click();
    await page.locator(rule("lowercase")).click();
    await counted(page);
    left = await build();
    next("rebuildLeft", left.milliseconds);
    await page.locator("#corpus-view .corpus-stale").waitFor();
    start = Date.now();
    await page.locator('[data-view="words"]').click();
    await words.nth(5).waitFor({ timeout: NEXT_WITHIN });
    next("wordsAfterCancel", Date.now() - start);
    assert.deepEqual(await words.allInnerTexts(), former, "The former analysis must stay");

    // An export.
    await menu(page, "#menu-save-corpus");
    let given = 0;
    page.on("download", () => { given += 1; });
    times.exporting = await leave("Exporting texts");
    await state(page).filter({ hasText: "Export cancelled." }).waitFor({ timeout: NEXT_WITHIN });
    assert.equal(await page.locator("#browser-work").isVisible(), false);
    await page.locator('[data-view="prepare"]').click();
    await page.locator("#prep-tab-texts").click();
    await page.locator('#file-list button[data-action^="fold:"]').first().click();
    start = Date.now();
    await page.locator('#file-list button[data-action^="text:"]').nth(3).click();
    await page.locator(".prep-reader article").filter({ hasText: /\w{4}/ }).waitFor();
    next("textAfterCancel", Date.now() - start);
    assert.equal(given, 0, "A cancelled export must give no file");
    start = Date.now();
    const { name } = await downloaded(page, () => menu(page, "#menu-save-corpus"));
    times.exportAfterCancel = Date.now() - start;
    assert.match(name, /^Cancelled_corpuswright_processed_\d{8}_\d{6}\.zip$/);

    // Files that are added to the open project.
    const more = join(folder, "more");
    await writeFiles(more, inventedCorpus({ texts: 4_400, words: 400, subcorpora: ["more"] }));
    const add = async () => {
      if (!await page.locator('#preparation [data-action="folder"]').isVisible()) await page.locator('#preparation [data-action="add"]').click();
      await pick(page, page.locator('#preparation [data-action="folder"]'), more);
    };
    await add();
    times.addingMore = await leave("Adding files to the project");
    await state(page).filter({ hasText: "Action cancelled." }).waitFor({ timeout: NEXT_WITHIN });
    assert.equal(await page.locator("#prep-tab-texts small").textContent(), "500");
    start = Date.now();
    await add();
    await page.waitForFunction(() => document.querySelector("#prep-tab-texts small").textContent === "4,900", null, { timeout: 60_000 });
    times.addedAfterCancel = Date.now() - start;
    assert.deepEqual(errors, []);
    return times;
  },

  /** Settings go out as a file and come back, and the export has what the screen shows. */
  async exports(folder) {
    const { errors, page } = await visitor();
    await writeFiles(folder, { ...inventedCorpus({ texts: 12, words: 300 }), "news/page.html": "<h1>One Title</h1><p>Words of a page.</p>" });
    await createProject(page, folder, "Résumé: a corpus / two");
    await page.locator("#prep-tab-cleaning").click();
    for (const name of ["lowercase", "remove_url_only_lines"]) await page.locator(rule(name)).click();
    await counted(page);
    const settings = await downloaded(page, () => page.getByRole("button", { name: "Save settings" }).click());
    assert.match(settings.name, /\.json$/);
    const saved = JSON.parse(settings.bytes.toString());
    assert.equal(JSON.stringify(saved).includes('"lowercase":true'), true);

    await page.locator(rule("lowercase")).click();
    // A rule with no effect on these texts is in a list that is closed.
    await click(page, rule("normalize_unicode"));
    await counted(page);
    const load = async (bytes, name = "settings.json") => {
      await pick(page, page.getByRole("button", { name: "Load settings" }), { name, mimeType: "application/json", buffer: bytes });
    };
    await load(settings.bytes);
    await page.locator(`${rule("lowercase")}:checked`).waitFor();
    assert.equal(await page.locator(rule("normalize_unicode")).isChecked(), false);
    assert.ok(await page.evaluate((file) => window.storedWithin(file, ['"lowercase":true'], 5_000), SETTINGS) !== null);
    // A file that is not one of settings changes nothing, and the page says so.
    await load(Buffer.from("not settings"), "other.json");
    await page.locator("#preparation .prep-alert").waitFor();
    assert.ok(!INTERNAL.test(await page.locator("#preparation .prep-alert").innerText()));
    await page.locator('#preparation [data-action="dismiss"]').click();
    assert.equal(await page.locator(rule("lowercase")).isChecked(), true);

    await page.locator("#prep-tab-repeated").click();
    await page.locator(ALL).first().click();
    assert.ok(await page.evaluate((file) => window.storedWithin(file, ['"entries":[{'], 5_000), EXCLUSIONS) !== null);
    const { name, bytes } = await downloaded(page, () => menu(page, "#menu-save-corpus"));
    const files = readZip(bytes);
    const top = name.replace(/\.zip$/, "");
    assert.deepEqual([...files.keys()].filter((path) => !path.startsWith(`${top}/`)), []);
    const inside = [...files.keys()].map((path) => path.slice(top.length + 1));
    assert.equal(inside.filter((path) => path.startsWith("texts/")).length, 13);
    assert.ok(inside.includes("manifest.json"), inside.join());
    const text = Buffer.from(files.get([...files.keys()].find((path) => path.endsWith("text-0001.txt")))).toString();
    assert.equal(text, text.toLowerCase());
    assert.ok(text.length > 1_000 && !text.includes("https://") && !text.includes("classroom"), text.slice(0, 200));
    assert.deepEqual(errors, []);
    return { name, files: inside.length };
  },

  /** A decision that is made in the instant before the page goes is there when it comes back. */
  async instants(folder) {
    const { errors, page } = await visitor();
    await writeFiles(folder, inventedCorpus({ texts: 500, words: 4_000 }));
    await createProject(page, folder, "Large corpus");
    const again = async (selectors) => {
      const loaded = page.waitForEvent("load");
      await page.evaluate((selectors) => {
        for (const selector of selectors) document.querySelector(selector).click();
        location.reload();
      }, selectors);
      await loaded;
      await prepared(page);
    };
    const three = ["lowercase", "remove_url_only_lines", "remove_figure_table_captions"];
    await page.locator("#prep-tab-cleaning").click();
    await page.locator(rule("lowercase")).waitFor();
    await again(three.map(rule));
    await page.locator("#prep-tab-cleaning").click();
    for (const name of three) assert.equal(await page.locator(rule(name)).isChecked(), true, `${name} must be there after the reload`);

    await page.locator("#prep-tab-repeated").click();
    await page.locator(ALL).first().waitFor({ timeout: 120_000 });
    await again([ALL, "#prep-tab-cleaning", rule("normalize_unicode")]);
    await page.locator("#prep-tab-cleaning").click();
    assert.equal(await page.locator(rule("normalize_unicode")).isChecked(), true);
    await page.locator("#prep-tab-repeated").click();
    await page.locator(ALL, { hasText: "Retain all" }).waitFor({ timeout: 120_000 });
    assert.equal((await page.evaluate((file) => window.storedFile(file), EXCLUSIONS)).entries.length, 500);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("corpuswright-unfinished")).length), 0);
    assert.deepEqual(errors, []);
  },

  /** The whole browser ends while a project is written. Afterwards the project is as before or as after. */
  async endings(folder) {
    const texts = join(folder, "texts");
    const more = join(folder, "more");
    await writeFiles(texts, inventedCorpus({ texts: 300, words: 2_000 }));
    await writeFiles(more, inventedCorpus({ texts: 200, words: 2_000, subcorpora: ["more"] }));
    const type = await browserType();
    const found = { creation: [], decisions: [], files: [] };

    const start = async (profile) => {
      const context = await type.launchPersistentContext(profile, { ...launchOptions, viewport: { width: 1366, height: 820 } });
      await watchStorage(context);
      const page = await openPage(context, address);
      return { context, page };
    };
    /** End every process of the browser that uses this profile, with no warning. */
    const end = async (context, profile) => {
      const closed = context.waitForEvent("close").catch(() => undefined);
      const processes = readdirSync("/proc").filter((name) => /^\d+$/.test(name)).filter((id) => {
        try { return readFileSync(`/proc/${id}/cmdline`, "utf8").split("\0").some((part) => part.includes(profile)); } catch { return false; }
      });
      assert.ok(processes.length > 0, "The browser must be running when it is ended");
      for (const id of processes) try { process.kill(Number(id), "SIGKILL"); } catch { /* It ended with another. */ }
      await Promise.race([closed, new Promise((done) => setTimeout(done, 5_000))]);
    };
    const open = async (page) => {
      const project = page.locator(".recent-project-name");
      await project.or(page.locator(".recent-projects-empty")).first().waitFor();
      // The address of the project opens it, and on the start screen its name does.
      if (await project.count() === 0) return null;
      if (await page.locator("#welcome-screen").isVisible()) await project.first().click();
      await page.waitForFunction(() => /^\d+$/.test(document.querySelector("#prep-tab-texts small").textContent), null, { timeout: 60_000 });
      await page.locator("#prep-tab-cleaning").click();
      await page.locator(rule("lowercase")).waitFor();
      assert.equal(await page.locator("#preparation .prep-alert").isVisible(), false, "The project must open without an error");
      return Number(await page.locator("#prep-tab-texts small").textContent());
    };

    for (const wait of [60, 180, 350, 700]) {
      const { folder: profile, remove } = await temporaryFolder();
      try {
        // While it is made.
        let { context, page } = await start(profile);
        await chooseFolder(page, texts);
        await page.locator("#project-create-form").waitFor({ state: "visible", timeout: 60_000 });
        await page.locator("#project-create-name").fill("Ended");
        await page.locator("#project-create-language").selectOption("en");
        await click(page, "#confirm-project-create-btn");
        await page.waitForTimeout(wait);
        await end(context, profile);
        ({ context, page } = await start(profile));
        let count = await open(page);
        assert.ok(count === null || count === 300, `${count} texts are neither none nor all of them`);
        found.creation.push(count ?? 0);
        if (count === null) await createProject(page, texts, "Ended");

        // While the exclusions and the rules change without a pause.
        await page.locator("#prep-tab-repeated").click();
        await page.locator(ALL).first().waitFor({ timeout: 120_000 });
        await page.evaluate(([all, lowercase]) => {
          const next = () => {
            const button = document.querySelector(all);
            if (button && !button.disabled) button.click();
            document.querySelector("#prep-tab-cleaning").click();
            document.querySelector(lowercase)?.click();
            document.querySelector("#prep-tab-repeated").click();
            setTimeout(next, 15);
          };
          next();
        }, [ALL, rule("lowercase")]);
        await page.waitForTimeout(600 + wait);
        await end(context, profile);
        ({ context, page } = await start(profile));
        assert.equal(await open(page), 300);
        const entries = (await page.evaluate((file) => window.storedFile(file), EXCLUSIONS))?.entries.length ?? 0;
        assert.ok(entries === 0 || entries === 300, `${entries} texts have the exclusion, and neither none nor all of them`);
        found.decisions.push(entries);
        await page.locator("#prep-tab-repeated").click();
        await page.locator(ALL, { hasText: entries ? "Retain all" : "Exclude all" }).first().waitFor({ timeout: 120_000 });

        // While files are added.
        await page.locator("#prep-tab-texts").click();
        await page.locator('#preparation [data-action="add"]').click();
        await pick(page, page.locator('#preparation [data-action="folder"]'), more);
        await page.waitForTimeout(wait);
        await end(context, profile);
        ({ context, page } = await start(profile));
        count = await open(page);
        assert.ok(count === 300 || count === 500, `${count} texts are neither those before nor those after`);
        found.files.push(count);
        await prepared(page);
        await context.close();
      } finally {
        await remove();
      }
    }
    return found;
  },

  /** A corpus of the size of British English, and one at the limits of the application. */
  async clicks(folder) {
    const measured = {};
    const frames = [];
    const measure = async (name, place) => {
      // A browser of its own: another would still have to clear the memory of the tests before this one.
      await browser?.close();
      browser = null;
      const { context, errors, page } = await visitor();
      const answers = {};
      const silences = {};
      const silent = async (phase) => {
        const { ms, until } = await page.evaluate(() => window.longestSilence());
        silences[phase] = ms;
        if (ms > ANSWERED_WITHIN) console.log(`${name}, ${phase}: nothing answered for ${ms} ms, until ${until}`);
        frames.push(...(await page.evaluate(() => window.slowFrames())).map((frame) => `${name}, ${phase}, ${frame}`));
      };
      const answer = async (what, selector) => {
        await page.locator(selector).first().waitFor({ timeout: 240_000 });
        answers[what] = await page.evaluate((selector) => window.answered(selector), selector);
      };
      await silent("start");
      await createProject(page, place, name);
      await silent("opening");
      // While everything is counted for the first time, and then after each change.
      // At the limit the Firefox of the tests would need many minutes to come to rest.
      const short = BROWSER === "firefox" && name.startsWith("limit");
      for (const during of short ? ["during counts"] : ["during counts", "at rest"]) {
        await answer(`Cleaning rules, ${during}`, "#prep-tab-cleaning");
        await answer(`a rule, ${during}`, rule(during === "at rest" ? "remove_url_only_lines" : "lowercase"));
        await answer(`Texts, ${during}`, "#prep-tab-texts");
        await answer(`a subcorpus, ${during}`, '#file-list button[data-action^="fold:"][aria-expanded="false"]');
        await answer(`a text, ${during}`, '#file-list button[data-action^="text:"]');
        await answer(`select all, ${during}`, '#file-list input[data-field="all"]');
        await answer(`select none, ${during}`, '#file-list input[data-field="all"]');
        await answer(`Speakers, ${during}`, "#prep-tab-speakers");
        await answer(`Repeated passages, ${during}`, "#prep-tab-repeated");
        await answer(`Exclude all, ${during}`, `${ALL}:not([disabled])`);
        await answer(`Retain all, ${during}`, `${ALL}:not([disabled])`);
        await silent(`clicks ${during}`);
        if (short) continue;
        await page.locator("#prep-tab-cleaning").click();
        await counted(page);
        await silent(`counts, ${during}`);
      }
      await answer("Build analysis", "#preparation button[data-action=build]:not([disabled])");
      await answer("Words, during the build", '[data-view="words"]');
      await answer("Prepare, during the build", '[data-view="prepare"]');
      await state(page).filter({ hasText: "Analysis built from processed text" }).waitFor({ timeout: 240_000 });
      await silent("build");
      for (const view of ["corpus", "words", "search", "ngrams", "keyness", "prepare"]) await answer(view, `[data-view="${view}"]`);
      await silent("screens");
      const file = page.waitForEvent("download", { timeout: 240_000 });
      await answer("the menu", "#app-menu-button");
      await answer("Export", "#menu-save-corpus");
      await answer("Texts, during the export", "#prep-tab-texts");
      await file.catch(async (error) => { throw Error(`${error.message}\n${name}: ${await state(page).textContent()}`); });
      await silent("export");
      assert.deepEqual(errors, []);
      await context.close();
      return { answers, silences };
    };
    // Every answer must come in time. The Firefox of the tests also stops by itself, at the limit and
    // not in every run, where an ordinary Firefox does not: app-times.mjs measures that one. What it
    // says of its memory is printed below, and only the times without a question are not judged.
    const lateIn = ({ answers, silences }) => Object.entries({
      ...answers,
      ...(BROWSER === "firefox" ? {} : Object.fromEntries(Object.entries(silences).map(([phase, ms]) => [`nothing answered in ${phase}`, ms]))),
    }).filter(([, ms]) => ms > ANSWERED_WITHIN);
    const late = [];
    for (const [name, corpus] of Object.entries({ british: { texts: 523, words: 3_750 }, limit: { texts: 4_900, words: 870 } })) {
      const place = join(folder, name);
      await writeFiles(place, inventedCorpus(corpus));
      measured[name] = await measure(name, place);
      const first = lateIn(measured[name]);
      if (first.length === 0) continue;
      // A wait of the application comes again, and one of the computer that the test shares does not.
      const second = measured[`${name}, again`] = await measure(`${name}, again`, place);
      const again = new Map(lateIn(second));
      for (const [what, ms] of first) {
        console.log(`Later than ${ANSWERED_WITHIN} ms: ${name}: ${what}: ${ms} ms, and ${again.has(what) ? `then ${again.get(what)} ms` : "not again"}`);
        if (again.has(what)) late.push(`${name}: ${what}: ${ms} ms, then ${again.get(what)} ms`);
      }
    }
    for (const line of collections()) console.log(`memory: ${line}`);
    if (late.length > 0) throw new Error(`Later than ${ANSWERED_WITHIN} ms:\n${late.join("\n")}\nThe slow frames:\n${frames.join("\n")}\n${JSON.stringify(measured)}`);
    return measured;
  },
};

await runScenarios(scenarios, chosen);
rmSync(BROWSER_LOG, { force: true });
// A browser that was ended can leave a connection that never closes.
process.exit();
