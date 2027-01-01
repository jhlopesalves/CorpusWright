/** Draws the picture that other sites show beside a link to the website. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { browserFailures, createCapturePage, launchCaptureBrowser, waitFor } from "../apps/desktop/scripts/browser-capture.mjs";

const website = fileURLToPath(new URL("../website", import.meta.url));
const output = resolve(process.argv[2] ?? join(website, "assets/social-preview.png"));
const asset = (name) => pathToFileURL(join(website, "assets", name)).href;
const temporary = mkdtempSync(join(tmpdir(), "corpuswright-social-preview-"));
let browser;
try {
  const html = join(temporary, "preview.html");
  writeFileSync(html, `<!DOCTYPE html>
<html lang="en-GB">
<meta charset="utf-8">
<title>CorpusWright</title>
<style>
@font-face { font-family: Newsreader; src: url("${asset("fonts/Newsreader.woff2")}"); font-weight: 400 500; }
@font-face { font-family: Manrope; src: url("${asset("fonts/Manrope.woff2")}"); font-weight: 200 800; }
* { box-sizing: border-box; margin: 0; }
body { width: 1200px; height: 630px; overflow: hidden; padding: 44px 56px 0; background: #fff; color: #17212d; }
header { display: flex; align-items: center; gap: 14px; font: 600 28px/1 Manrope; letter-spacing: -0.015em; }
header img { width: 44px; height: 44px; }
p { margin: 20px 0 30px; font: 400 36px/1.2 Newsreader; letter-spacing: -0.012em; }
.map { display: block; width: 1088px; border-radius: 14px 14px 0 0; }
</style>
<header><img src="${asset("mark-small-light.svg")}" alt="">CorpusWright</header>
<p>Open-source software for quantitative corpus linguistics.</p>
<img class="map" src="${asset("pictures/map.webp")}" alt="">
</html>`);
  browser = await launchCaptureBrowser();
  const page = await createCapturePage(browser, 1200, 630);
  try {
    await page.navigate(pathToFileURL(html).href);
    await waitFor(page, "[...document.images].every((image) => image.complete && image.naturalWidth > 0)");
    await page.evaluate("document.fonts.ready");
    assert.deepEqual(browserFailures(browser, page.sessionId), []);
    const pixels = await page.screenshot();
    writeFileSync(output, pixels);
    process.stdout.write(`${output}: 1200 by 630, ${pixels.length} bytes\n`);
  } finally {
    await page.close();
  }
} finally {
  await browser?.close();
  rmSync(temporary, { recursive: true, force: true });
}
