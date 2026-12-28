/**
 * The projects of the browser application: that every decision is kept while the corpus is counted,
 * after a write that fails and with two tabs, and what is said of files that are not opened.
 *
 * Usage: node website/app-projects.mjs STAGE_DIR [SCENARIO...]
 */
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import {
  BROWSER, createProject, end, errorsOf, INTERNAL, inventedCorpus, launch, openPage, pick, prepared, runScenarios, serve,
  SLOWER, watchStorage, writeFiles,
} from "./app-harness.mjs";

const [stageArgument, ...chosen] = process.argv.slice(2);
if (!stageArgument) throw new Error("Usage: node website/app-projects.mjs STAGE_DIR [SCENARIO...]");

const SETTINGS = ".corpuswright/prepare-settings.json";
const EXCLUSIONS = ".corpuswright/prepare-exclusions.json";
/** A change is in the storage within this time, whatever is being calculated. */
const STORED_WITHIN = 500 * SLOWER;
const { server, address } = await serve(resolve(stageArgument));
const browser = await launch();

/** A context with its own storage, whose pages must not report an error. */
async function visitor() {
  const context = await browser.newContext({ viewport: { width: 1366, height: 820 } });
  await watchStorage(context);
  return { context, errors: errorsOf(context), open: () => openPage(context, address) };
}

const rule = (name) => `input[data-field="rule:${name}"]`;
const checked = (page, name) => page.locator(rule(name)).isChecked();
const evaluating = (page) => page.locator("#preparation").getByText("Evaluating rules on");
const storageStatus = (page) => page.locator("#browser-storage-status");

/** Click in the page itself, and measure until the storage has the change. */
function changeStored(page, selector, file, expected) {
  return page.evaluate(async ({ selector, file, expected, limit }) => {
    document.querySelector(selector).click();
    return window.storedWithin(file, expected, limit);
  }, { selector, file, expected, limit: 30_000 });
}

/** `alone` is what the same change takes when nothing is calculated, for one that is long by itself. */
const inTime = (what, milliseconds, alone = 0) => {
  const limit = Math.max(STORED_WITHIN, 2 * alone);
  assert.ok(milliseconds !== null && milliseconds <= limit,
    `${what}: stored after ${milliseconds ?? "more than 30000"} ms, and the limit is ${limit} ms`);
  return milliseconds;
};

const ALL_PASSAGES = '#preparation #file-list [data-action="bulk:sentence_fragment"]';
const calm = (page) => page.waitForFunction(
  () => !/Scanning|Extracting|Updating/.test(document.querySelector(".prep-top small").textContent), null, { timeout: 120_000 },
);

/** Exclude a passage of every text and retain it again while nothing is calculated. The longer time of the two. */
async function excludedAlone(page) {
  const all = page.locator(ALL_PASSAGES);
  await all.waitFor();
  await calm(page);
  const excluded = await changeStored(page, ALL_PASSAGES, EXCLUSIONS, ['"entries":[{']);
  await all.filter({ hasText: "Retain all" }).waitFor();
  await calm(page);
  const retained = await changeStored(page, ALL_PASSAGES, EXCLUSIONS, ['"entries":[]']);
  await all.filter({ hasText: "Exclude all" }).waitFor();
  await calm(page);
  return Math.max(excluded, retained);
}

async function smallProject(page, folder, name = "Small corpus") {
  await writeFiles(folder, inventedCorpus({ texts: 12, words: 300 }));
  await createProject(page, folder, name);
}

async function closeProject(page) {
  await page.locator("#app-menu-button").click();
  await page.locator("#menu-close-project").click();
  await page.locator("#welcome-screen").waitFor({ state: "visible" });
}

const scenarios = {
  /** 500 texts and two million words: the counts take several seconds after each change. */
  async decisions(folder) {
    const { errors, open } = await visitor();
    await writeFiles(folder, inventedCorpus({ texts: 500, words: 4_000 }));
    const page = await open();
    await createProject(page, folder, "Large corpus");
    await page.locator("#prep-tab-cleaning").click();
    await page.locator(rule("lowercase")).waitFor();
    await evaluating(page).waitFor();

    const times = {};
    const three = ["lowercase", "remove_url_only_lines", "remove_figure_table_captions"];
    await page.evaluate(async (selectors) => {
      for (const selector of selectors) {
        document.querySelector(selector).click();
        await new Promise((done) => setTimeout(done, 80));
      }
    }, three.map(rule));
    times.threeRules = inTime("Three rules", await page.evaluate(
      ([file, expected]) => window.storedWithin(file, expected, 5_000),
      [SETTINGS, three.map((name) => `"${name}":true`)],
    ));
    await page.waitForTimeout(1_000 - times.threeRules);
    assert.ok(await evaluating(page).isVisible(), "The counts must still run at the reload, or the test shows nothing");
    await page.reload();
    await prepared(page);
    await page.locator("#prep-tab-cleaning").click();
    await page.locator(rule("lowercase")).waitFor();
    for (const name of three) assert.equal(await checked(page, name), true, `${name} must be there after the reload`);

    // Each rule by itself, while the counts of the one before it run.
    await evaluating(page).waitFor();
    for (const name of ["normalize_unicode", "remove_email_only_lines", "remove_doi_only_lines"]) {
      times[name] = inTime(name, await changeStored(page, rule(name), SETTINGS, [`"${name}":true`]));
      await page.waitForTimeout(100);
      assert.ok(await evaluating(page).isVisible(), "The counts must run during the next change");
    }

    // A text opens and an exclusion is kept during the counts.
    await page.locator("#prep-tab-repeated").click();
    times.exclusionAlone = await excludedAlone(page);
    await page.locator("#prep-tab-cleaning").click();
    await page.locator(rule("expand_ligatures")).click();
    await evaluating(page).waitFor();
    await page.locator("#prep-tab-repeated").click();
    times.exclusion = inTime("An exclusion", await changeStored(page, ALL_PASSAGES, EXCLUSIONS, ['"entries":[{']), times.exclusionAlone);
    await page.locator("#prep-tab-texts").click();
    await page.locator('#file-list button[data-action^="fold:"]').first().click();
    const before = Date.now();
    await page.locator('#file-list button[data-action^="text:"]').nth(3).click();
    await page.locator('#file-list button[aria-current="true"]').waitFor();
    await page.locator(".prep-reader article").filter({ hasText: /\w{4}/ }).waitFor();
    times.openText = Date.now() - before;
    assert.ok(times.openText <= 1_000 * SLOWER, `A text must open during the counts, and took ${times.openText} ms`);

    // The analysis does not wait for the counts, and has the decisions.
    await page.locator("#prep-tab-cleaning").click();
    await page.locator(rule("remove_isolated_page_markers")).click();
    await evaluating(page).waitFor();
    const build = Date.now();
    await page.locator('button[data-action="build"]').click();
    await page.locator("#status-bar", { hasText: "Analysis built from processed text: 500 texts" }).waitFor({ timeout: 60_000 });
    times.build = Date.now() - build;
    await page.locator('[data-view="words"]').click();
    const types = page.locator("#words-view [role=row], #words-view tr");
    await types.nth(5).waitFor();
    // Every text has the excluded line, and the word is nowhere else.
    await page.locator("#words-view input").first().fill("classroom");
    await types.nth(5).waitFor({ state: "detached" });
    assert.ok(!(await types.allInnerTexts()).join("\n").includes("classroom"), "The excluded passage must not be in the analysis");
    assert.deepEqual(errors, []);
    return times;
  },

  /** While repeated passages are read again, a decision is stored or its button is disabled. */
  async readings(folder) {
    const { errors, open } = await visitor();
    await writeFiles(folder, {
      ...inventedCorpus({ texts: 500, words: 4_000 }),
      "news/page.html": "<p>Invented Archive of Classroom Texts</p><p>One more invented text.</p>",
    });
    const page = await open();
    await createProject(page, folder, "Large corpus");
    const reading = () => page.evaluate(() => /Scanning|Extracting/.test(document.querySelector(".prep-top small").textContent));
    await page.locator("#prep-tab-repeated").click();
    const times = { alone: await excludedAlone(page) };
    await page.locator('[data-field="minimum"]').fill("4");
    assert.ok(await reading(), "The passages must be read at the click, or the test shows nothing");
    times.anotherMinimum = inTime("An exclusion", await changeStored(page, ALL_PASSAGES, EXCLUSIONS, ['"entries":[{']), times.alone);
    await page.locator(ALL_PASSAGES, { hasText: "Retain all" }).waitFor();
    await calm(page);

    // The lines of another extraction may be others: nothing is offered until they are read.
    await page.locator("#prep-tab-cleaning").click();
    assert.equal(await page.evaluate((all) => {
      document.querySelector('[data-action="option:extract_html=true"]').click();
      document.querySelector("#prep-tab-repeated").click();
      return document.querySelector(all).disabled;
    }, ALL_PASSAGES), true, "A passage of the former extraction must not be offered");
    await page.locator(`${ALL_PASSAGES}:not([disabled])`).waitFor({ timeout: 60_000 });
    times.afterExtraction = inTime("The passages retained again", await changeStored(page, ALL_PASSAGES, EXCLUSIONS, ['"entries":[]']), times.alone);
    await calm(page);

    // The same when the texts are loaded again. Whatever is offered at any moment is kept.
    await page.locator("#prep-tab-texts").click();
    await page.locator('#file-list button[data-action^="fold:"]').first().click();
    await page.locator('#file-list input[data-field^="tick:"]').first().check();
    const disabled = await page.evaluate(async (rule) => {
      document.querySelector('#preparation [data-action="remove"]').click();
      document.querySelector("#prep-tab-cleaning").click();
      let seen = false;
      new MutationObserver((changes) => { seen ||= changes.some(({ target }) => target.matches(rule)); })
        .observe(document.querySelector("#preparation"), { subtree: true, attributes: true, attributeFilter: ["disabled"] });
      const start = performance.now();
      while (document.querySelector('#preparation [data-action="undo"]').hidden || document.querySelector(rule).disabled) {
        if (performance.now() - start > 30_000) throw new Error("The texts were not loaded again");
        await new Promise((done) => setTimeout(done, 1));
      }
      document.querySelector(rule).click();
      return seen;
    }, rule("lowercase"));
    assert.ok(disabled, "A rule must not be offered while the texts are loaded");
    assert.ok(await page.evaluate(([file]) => window.storedWithin(file, ['"lowercase":true'], 5_000), [SETTINGS]) !== null);
    assert.deepEqual(errors, []);
    return times;
  },

  /** The storage refuses writes on command, in the worker that writes. */
  async refusals(folder) {
    const { context, errors, open } = await visitor();
    await context.route(/worker[^/]*\.js$/, async (route) => {
      const answer = await route.fetch();
      const refusing = `{ const put = IDBObjectStore.prototype.put; let refusals = 0;
        new BroadcastChannel("refusals").onmessage = ({ data }) => { refusals = data; };
        IDBObjectStore.prototype.put = function (...args) {
          if (refusals > 0) { refusals -= 1; throw new DOMException("Refused by the test", "QuotaExceededError"); }
          return put.apply(this, args);
        }; }\n`;
      await route.fulfill({ response: answer, body: refusing + await answer.text() });
    });
    const page = await open();
    const refuse = (times) => page.evaluate((count) => {
      new BroadcastChannel("refusals").postMessage(count);
      return new Promise((done) => setTimeout(done, 100));
    }, times);
    await smallProject(page, folder);
    assert.equal(await storageStatus(page).isVisible(), false);
    await page.locator("#prep-tab-cleaning").click();

    // A write that fails once.
    await refuse(1);
    await page.locator(rule("lowercase")).click();
    await storageStatus(page).filter({ hasText: "This project is not being kept. The browser's storage is full." }).waitFor();
    await storageStatus(page).waitFor({ state: "hidden" });
    assert.ok(JSON.stringify(await page.evaluate((file) => window.storedFile(file), SETTINGS)).includes('"lowercase":true'));

    // Writes that always fail: the work goes on, and the page says that it is not kept.
    await refuse(1e9);
    await page.locator(rule("remove_url_only_lines")).click();
    await storageStatus(page).waitFor({ state: "visible" });
    await page.locator(rule("remove_figure_table_captions")).click();
    await page.waitForTimeout(3_500);
    assert.equal(await storageStatus(page).isVisible(), true, "The warning must stay while nothing is kept");
    assert.ok(!INTERNAL.test(await storageStatus(page).textContent()));
    assert.equal(await checked(page, "remove_figure_table_captions"), true);
    const stored = await page.evaluate((file) => window.storedFile(file), SETTINGS);
    assert.equal(stored.cleaning_config.remove_url_only_lines, false, "The test must have refused the write");

    // The storage works again: everything that waited is written, with no further change.
    await refuse(0);
    await storageStatus(page).waitFor({ state: "hidden", timeout: 40_000 });
    await page.reload();
    await prepared(page);
    await page.locator("#prep-tab-cleaning").click();
    for (const name of ["lowercase", "remove_url_only_lines", "remove_figure_table_captions"]) {
      assert.equal(await checked(page, name), true, `${name} must be there after the reload`);
    }
    assert.deepEqual(errors, []);
  },

  async tabs(folder) {
    const { errors, open } = await visitor();
    const first = await open();
    await smallProject(first, folder);
    const projectAddress = first.url();
    assert.match(projectAddress, /#project=/);

    const refused = async (page) => {
      await page.getByText("This project is already open in another tab.").first().waitFor();
      assert.equal(await page.locator("#welcome-screen").isVisible(), true, "The second tab must not show the project");
    };
    const second = await open();
    await second.locator(".recent-project-name", { hasText: "Small corpus" }).click();
    await refused(second);

    // A project that is open elsewhere is not removed either.
    await second.getByRole("button", { name: "Remove from this browser" }).click();
    await second.getByRole("button", { name: "Remove project" }).click();
    await second.getByText("This project is open in another tab. It was not removed.").first().waitFor();
    await first.locator("#prep-tab-cleaning").click();
    inTime("A rule in the first tab", await changeStored(first, rule("lowercase"), SETTINGS, ['"lowercase":true']));

    // Closed in the first tab, it opens in the second.
    await first.close();
    await second.locator(".recent-project-name", { hasText: "Small corpus" }).click();
    await prepared(second);
    await second.locator("#prep-tab-cleaning").click();
    assert.equal(await checked(second, "lowercase"), true);

    const third = await open();
    await third.locator(".recent-project-name", { hasText: "Small corpus" }).click();
    await refused(third);
    // A crash frees the project too. Only Chromium crashes on command.
    if (BROWSER === "chromium") {
      const session = await second.context().newCDPSession(second);
      const crash = second.waitForEvent("crash");
      void session.send("Page.crash").catch(() => undefined);
      await crash;
    } else await second.close();
    await third.locator(".recent-project-name", { hasText: "Small corpus" }).click();
    await prepared(third);
    // The project closed on the start screen is free as well.
    await closeProject(third);
    const fourth = await open();
    await fourth.locator(".recent-project-name", { hasText: "Small corpus" }).click();
    await prepared(fourth);
    assert.deepEqual(errors, []);
  },

  async files(folder) {
    const { errors, open } = await visitor();
    const page = await open();
    const notOpened = page.locator("#browser-not-opened");
    const pdf = "%PDF-1.4";
    const give = (button, paths) => pick(page, page.locator(button), paths);

    await writeFiles(folder, { "only/one.pdf": pdf, "only/two.pdf": pdf, "only/deep/three.PDF": pdf });
    await give("#project-create-add-folder", join(folder, "only"));
    await notOpened.getByText("3 PDF files not opened. PDF files are supported in the desktop application.").waitFor();
    assert.deepEqual((await notOpened.locator("li").allTextContents()).sort(),
      ["only/deep/three.PDF", "only/one.pdf", "only/two.pdf"]);
    assert.equal(await page.locator("#project-create-form").isVisible(), false);
    await notOpened.getByRole("button", { name: "Close the list of files not opened" }).click();
    assert.equal(await notOpened.isVisible(), false);

    // More text than the limit is refused by its size, before it is read.
    await writeFiles(folder, { "large/a.txt": "word ".repeat(3_200_000), "large/b.txt": "word ".repeat(3_200_000) });
    await give("#project-create-add-folder", join(folder, "large"));
    await page.getByText("The selection exceeds the limit of 30 MB or 5,000 files: 2 files, 32 MB.").first().waitFor();
    assert.equal(await page.locator("#project-create-form").isVisible(), false);
    await writeFiles(folder, Object.fromEntries(Array.from({ length: 5_001 }, (_, n) => [`many/${n}.txt`, "word"])));
    await give("#project-create-add-folder", join(folder, "many"));
    await page.getByText("The selection exceeds the limit of 30 MB or 5,000 files: 5,001 files, 0 MB.").first().waitFor();

    // A mixture opens what it can and names the rest, there and in Prepare.
    await writeFiles(folder, {
      "mixed/a.txt": "Invented words in a first text.", "mixed/b.html": "<p>Invented words in a second text.</p>",
      "mixed/c.pdf": pdf, "mixed/picture.png": "not a picture",
    });
    await createProject(page, join(folder, "mixed"), "Mixed files");
    await notOpened.getByText("1 PDF file not opened.").waitFor();
    await notOpened.getByText("1 file not opened. Plain text, HTML and Word files are supported.").waitFor();
    assert.deepEqual(await notOpened.locator("li").allTextContents(), ["mixed/c.pdf", "mixed/picture.png"]);

    // The dialogue names the project. Cancel keeps it and the button removes it.
    await closeProject(page);
    const remove = page.getByRole("button", { name: "Remove from this browser" });
    await remove.click();
    const dialogue = page.locator("#remove-project-dialog");
    await dialogue.getByText("Mixed files").waitFor();
    assert.equal(await dialogue.getByRole("button", { name: "Cancel" }).evaluate((node) => node === document.activeElement), true);
    await dialogue.getByRole("button", { name: "Cancel" }).click();
    await page.reload();
    await page.locator(".recent-project-name", { hasText: "Mixed files" }).waitFor();
    await remove.click();
    await dialogue.getByRole("button", { name: "Remove project" }).click();
    await page.locator(".recent-projects-empty").waitFor();
    await page.reload();
    await page.locator(".recent-projects-empty").waitFor();
    assert.deepEqual(errors, []);
  },
};

await runScenarios(scenarios, chosen);
await end(browser, server);
