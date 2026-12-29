/** The way through the browser application, from the first files to a project that is removed. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { launch, pick, serve, temporaryFolder, writeFiles } from "./app-harness.mjs";
import { makeDocx } from "./app-zip.mjs";

const [stage, output] = process.argv.slice(2).map((v) => resolve(v));
if (!stage || !output) {
  throw new Error("Usage: node website/app-browser.mjs STAGE_DIR SCREENSHOT_DIR");
}

function processTreeRss() {
  const ps = spawnSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8" });
  if (ps.status !== 0) return null;
  const rows = ps.stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  const descendants = new Set([process.pid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [pid, parent] of rows) {
      if (descendants.has(parent) && !descendants.has(pid)) {
        descendants.add(pid);
        changed = true;
      }
    }
  }
  return rows.filter(([pid]) => descendants.has(pid)).reduce((sum, row) => sum + row[2] * 1024, 0);
}

await mkdir(output, { recursive: true });
const { folder, remove } = await temporaryFolder();
const corpusDir = join(folder, "corpus");

const notice1 = "Copyright 2026 Synthetic Archive Press";
const notice2 = "All rights reserved for classroom distribution";

await writeFiles(corpusDir, {
  "news/report-one.txt": [
    notice1,
    notice2,
    "Ann: Morning report on AMBER signals at the café.",
    "Bob: AMBER readings remained steady across the bay.",
  ].join("\n"),
  "news/report-two.html":
    `<!doctype html><html><body><p>${notice1}</p><p>${notice2}</p>` +
    "<p>AMBER &amp; quartz samples arrived at the café.</p>" +
    "<p>Ann: Evening summary confirmed every reading.</p></body></html>",
  "letters/letter-one.docx": makeDocx([
    notice1,
    notice2,
    "Dear colleague, the AMBER notes from the café reached London safely.",
    "Bob: Please keep these observations with the winter ledger.",
  ]),
  "letters/letter-two.txt": [
    notice1,
    notice2,
    "Field note mentions AMBER light above the northern ridge.",
    "Additional calm sentences stay outside the repeated header.",
  ].join("\n"),
});

const { server, origin, address } = await serve(stage);
const browser = await launch();

const consoleErrors = [];
const pageErrors = [];
const httpErrors = [];
const cspViolations = [];
const offOriginRequests = [];
const postLoadRequests = [];
const faviconRequests = [];
let allowRequests = true;
let initialRequestCount = 0;
let reloadRequestCount = 0;
let phase = "initial";

let page = null;
try {
  const context = await browser.newContext({ viewport: { width: 1366, height: 820 } });
  page = await context.newPage();

  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__cspViolations.push({
        directive: event.violatedDirective,
        blockedUri: event.blockedURI,
      });
    });
  });

  const faviconUrl = `${origin}/CorpusWright/app/favicon.png`;
  await page.route("**/*", (route) => {
    const reqUrl = route.request().url();
    if (!reqUrl.startsWith("data:") && !reqUrl.startsWith("blob:")) {
      const parsed = new URL(reqUrl);
      if (parsed.origin !== origin) {
        offOriginRequests.push(reqUrl);
        return route.abort();
      }
      if (!allowRequests) {
        if (reqUrl === faviconUrl && faviconRequests.length < 2) {
          faviconRequests.push(reqUrl);
          return route.continue();
        }
        postLoadRequests.push(reqUrl);
        return route.abort();
      }
      if (phase === "initial") initialRequestCount += 1;
      else if (phase === "reload") reloadRequestCount += 1;
    }
    return route.continue();
  });

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      httpErrors.push({ url: res.url(), status: res.status() });
    }
  });

  const shot = async (name) => {
    await page.screenshot({ path: join(output, `${name}.png`), animations: "disabled" });
  };

  const timings = {};
  const t0 = performance.now();
  await page.goto(address, { waitUntil: "networkidle" });
  await page.locator("#recent-projects-title", { hasText: "Projects in this browser" }).waitFor();
  await page.waitForTimeout(250);
  timings.initialLoadSeconds = Number(((performance.now() - t0) / 1000).toFixed(3));
  // Pause network checks until we explicitly reload the page.
  allowRequests = false;
  phase = "workflow";

  // Step 1: Verify start screen copy and hidden desktop-only controls.
  const storageNote = await page.locator("#browser-storage-note").textContent();
  assert.equal(
    storageNote,
    "Projects are kept in this browser and are not uploaded. Clearing the browser's data removes them.",
  );
  assert.equal(await page.locator(".project-folder").isHidden(), true, "Project folder must be hidden");
  assert.equal(await page.locator("#btn-open-project").innerText(), "Open project file");
  await shot("01-start");

  // Quick verification of file picker staging, then clear selection.
  await pick(page, page.locator("#project-create-add-files"), [join(corpusDir, "news", "report-one.txt")]);
  await page.locator("#project-create-form").waitFor({ state: "visible", timeout: 30000 });
  await page.getByRole("button", { name: "Clear selection" }).click();
  await page.locator("#project-create-form").waitFor({ state: "hidden" });

  // Quick verification of drag-and-drop staging on the drop zone, then clear selection.
  await page.evaluate(async () => {
    const dt = new DataTransfer();
    dt.items.add(new File(["Synthetic drop sample text."], "dropped.txt", { type: "text/plain" }));
    const zone = document.getElementById("project-create-sources");
    zone.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
    zone.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await page.locator("#project-create-form").waitFor({ state: "visible", timeout: 30000 });
  await page.getByRole("button", { name: "Clear selection" }).click();
  await page.locator("#project-create-form").waitFor({ state: "hidden" });

  // Step 2: Select folder, fill metadata, create project.
  await pick(page, page.locator("#project-create-add-folder"), corpusDir);
  await page.locator("#project-create-form").waitFor({ state: "visible", timeout: 30000 });
  await page.locator("#project-create-source-summary").filter({ hasText: "4 files" }).waitFor({ timeout: 30000 });
  await page.locator("#project-create-name").fill("Browser corpus");
  await page.locator("#project-create-language").selectOption("en");
  await page.locator("#project-create-description").fill("Four texts for a test");
  await shot("02-new-project-form");

  const tCreate = performance.now();
  await page.locator("#confirm-project-create-btn").click();
  await page.locator("#project-workspace").waitFor({ state: "visible", timeout: 60000 });
  await page.locator("#file-list").filter({ hasText: "report-one.txt" }).waitFor({ timeout: 60000 });
  timings.createToPrepareSeconds = Number(((performance.now() - tCreate) / 1000).toFixed(3));

  // Step 3: Verify subcorpora in Prepare and open a text in Reader (Original & Processed).
  const fileListText = await page.locator("#file-list").innerText();
  assert.ok(fileListText.includes("news"), "Prepare list must show news subcorpus");
  assert.ok(fileListText.includes("letters"), "Prepare list must show letters subcorpus");

  await page.locator('#file-list button[data-action^="text:"]').filter({ hasText: "report-one.txt" }).click();
  await page.locator(".prep-reader.open article").filter({ hasText: "AMBER" }).waitFor({ timeout: 30000 });
  await shot("03-prepare-reader-original");

  await page.locator('.prep-reader button[data-action="processed"]').click();
  await page.locator('.prep-reader button[data-action="processed"][aria-pressed="true"]').waitFor();
  await shot("04-prepare-reader-processed");

  // Step 4: Toggle one cleaning rule (lowercase) and exclude one repeated passage.
  await page.locator("#prep-tab-cleaning").click();
  const lowercaseBox = page.locator('input[data-field="rule:lowercase"]');
  await lowercaseBox.waitFor({ timeout: 30000 });
  await lowercaseBox.check();
  await page.waitForFunction(
    () => document.querySelector('input[data-field="rule:lowercase"]')?.checked === true,
  );
  // Check reader reflects lowercase in processed view.
  await page.locator(".prep-reader article").filter({ hasText: "amber signals" }).waitFor({ timeout: 30000 });

  await page.locator("#prep-tab-repeated").click();
  await page.locator('[data-action^="exclude:"], [data-action^="bulk:"]').first().waitFor({ timeout: 60000 });
  const excludeButton = page.locator('.prep-pass button[data-action^="exclude:"]').first();
  if (await excludeButton.count()) {
    await excludeButton.click();
  } else {
    await page.locator('button[data-action^="bulk:"]').first().click();
  }
  await page.locator(".prep-top p").filter({ hasText: "excluded." }).waitFor({ timeout: 30000 });
  await shot("05-prepare-decisions");

  // Step 5: Build analysis and open Corpus, Words, Search with subcorpora.
  const tBuild = performance.now();
  await page.locator('button[data-action="build"]').click();
  await page.locator("#status-bar", { hasText: "Analysis built from processed text" }).waitFor({ timeout: 60000 });
  timings.buildAnalysisSeconds = Number(((performance.now() - tBuild) / 1000).toFixed(3));

  await page.locator('[data-view="corpus"]').click();
  await page.locator("#corpus-view").waitFor({ state: "visible", timeout: 30000 });
  await page.locator("#corpus-view").filter({ hasText: "news" }).waitFor({ timeout: 30000 });
  await page.locator("#corpus-view").filter({ hasText: "letters" }).waitFor({ timeout: 30000 });
  await shot("06-analyse-corpus");

  await page.locator('[data-view="words"]').click();
  await page.locator("#words-view").waitFor({ state: "visible", timeout: 30000 });
  await page.locator("#words-view").filter({ hasText: "amber" }).waitFor({ timeout: 30000 });
  await shot("07-analyse-words");

  await page.locator('[data-view="search"]').click();
  await page.locator("#search-view").waitFor({ state: "visible", timeout: 30000 });
  const searchBox = page.getByRole("combobox", { name: "Search a word or phrase" });
  await searchBox.fill("amber");
  await searchBox.press("Enter");
  await page.locator("#search-view .lines-list .is-node").first().waitFor({ timeout: 30000 });
  await shot("08-analyse-search");

  const headerAfterDecisions = await page.locator("#preparation .prep-top p").textContent();
  cspViolations.push(...(await page.evaluate(() => window.__cspViolations)));

  // Step 6: Reload the page and verify the project and its decisions persist.
  allowRequests = true;
  phase = "reload";
  const tReload = performance.now();
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("#project-workspace").waitFor({ state: "visible", timeout: 60000 });
  await page.locator("#file-list").filter({ hasText: "report-one.txt" }).waitFor({ timeout: 60000 });
  await page.locator(".prep-top p").filter({ hasText: "excluded." }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(250);
  timings.reloadSeconds = Number(((performance.now() - tReload) / 1000).toFixed(3));
  allowRequests = false;
  phase = "post-reload";

  const headerAfterReload = await page.locator("#preparation .prep-top p").textContent();
  assert.equal(headerAfterReload, headerAfterDecisions, "Token and exclusion summary must match after reload");
  await page.locator("#prep-tab-cleaning").click();
  assert.equal(
    await page.locator('input[data-field="rule:lowercase"]').isChecked(),
    true,
    "Lowercase rule must remain checked after reload",
  );
  await shot("09-after-reload");

  // Close project, verify Start screen lists saved project with date & size, then remove it.
  await page.locator("#app-menu-button").click();
  await page.locator("#menu-close-project").click();
  await page.locator("#welcome-screen").waitFor({ state: "visible", timeout: 30000 });
  await page.locator(".recent-project-name", { hasText: "Browser corpus" }).waitFor({ timeout: 30000 });
  const metaText = await page.locator(".recent-project-meta").first().textContent();
  assert.ok(metaText && metaText.includes("KB"), `Expected size in project metadata, got: ${metaText}`);
  assert.ok(!metaText.includes("·"), "Metadata must not contain a middle dot");
  await shot("10-start-with-project");

  await page.getByRole("button", { name: "Remove from this browser" }).first().click();
  await page.locator("#remove-project-dialog").getByText("Browser corpus").waitFor();
  await shot("11-remove");
  await page.getByRole("button", { name: "Remove project" }).click();
  await page.locator(".recent-projects-empty", { hasText: "No projects in this browser." }).waitFor({ timeout: 30000 });

  cspViolations.push(...(await page.evaluate(() => window.__cspViolations)));
  const jsHeap = await page.evaluate(() =>
    performance.memory ? performance.memory.usedJSHeapSize : null,
  );
  const rssBytes = processTreeRss();

  assert.deepStrictEqual(offOriginRequests, [], `Off-origin requests: ${JSON.stringify(offOriginRequests)}`);
  assert.deepStrictEqual(postLoadRequests, [], `Post-load network requests: ${JSON.stringify(postLoadRequests)}`);
  assert.deepStrictEqual(consoleErrors, [], `Console errors: ${JSON.stringify(consoleErrors)}`);
  assert.deepStrictEqual(pageErrors, [], `Page errors: ${JSON.stringify(pageErrors)}`);
  assert.deepStrictEqual(httpErrors, [], `HTTP errors: ${JSON.stringify(httpErrors)}`);
  assert.deepStrictEqual(cspViolations, [], `CSP violations: ${JSON.stringify(cspViolations)}`);

  console.log(
    JSON.stringify({
      ok: true,
      initialRequestCount,
      reloadRequestCount,
      lazyFaviconRequests: faviconRequests.length,
      offOriginRequests: offOriginRequests.length,
      postLoadRequests: postLoadRequests.length,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      httpErrors: httpErrors.length,
      cspViolations: cspViolations.length,
      projectMeta: metaText,
      headerAfterDecisions,
      headerAfterReload,
      timings,
      jsHeapBytes: jsHeap,
      processTreeRssBytes: rssBytes,
    }, null, 2),
  );
} catch (error) {
  let welcomeStatus = null;
  let statusBar = null;
  try {
    welcomeStatus = await page.locator("#welcome-status").textContent();
    statusBar = await page.locator("#status-bar").textContent();
  } catch { /* ignore */ }
  console.error(JSON.stringify({
    failed: true,
    error: String(error),
    welcomeStatus,
    statusBar,
    offOriginRequests,
    postLoadRequests,
    consoleErrors,
    pageErrors,
    httpErrors,
    cspViolations,
  }, null, 2));
  throw error;
} finally {
  await browser.close();
  server.close();
  await remove();
}
