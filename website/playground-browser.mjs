/** Browser checks of staged files. A private benchmark can supply real packages instead of fixtures. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat, mkdir, writeFile } from "node:fs/promises";
import { resolve, extname, join, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const [stage, output] = process.argv.slice(2).map(v => resolve(v));
const { chromium, firefox, webkit } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const { corpora } = JSON.parse(await readFile(join(stage, "corpuswright-corpora/catalogue.json"), "utf8"));
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
await mkdir(output, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    let path = resolve(stage, "." + decodeURIComponent(new URL(req.url, "http://localhost").pathname));
    assert.ok(path.startsWith(stage + sep) || path === stage);
    if ((await stat(path)).isDirectory()) path = join(path, "index.html");
    const body = await readFile(path);
    res.writeHead(200, { "content-type": mime[extname(path)] ?? "application/octet-stream", "content-length": body.length });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const address = origin + "/CorpusWright/playground/";
const timings = [];
const failures = [];
const now = () => performance.now();
const seconds = start => (now() - start) / 1000;
const frame = page => page.frameLocator("#playground-frame");
async function opened(page) {
  await frame(page).locator('[data-view="corpus"]:not([disabled])').waitFor({timeout:120000});
}
async function landing(page) {
  await page.goto(address);
  await page.locator(".playground-card button[data-corpus]").first().waitFor();
}
async function enter(page, corpus, keyboard=false) {
  const start = now();
  const trigger = page.locator(`button[data-corpus="${corpus.id}"]`);
  if (keyboard) { await trigger.focus(); await trigger.press("Enter"); }
  else await trigger.click();
  await opened(page);
  await frame(page).locator("#status-bar").filter({hasText:corpus.analysis.tokens.toLocaleString("en-GB")}).waitFor({timeout:120000});
  return seconds(start);
}
async function search(page, query) {
  const f = frame(page);
  await f.locator('[data-view="search"]').click();
  const field = f.getByRole("combobox", {name:"Search a word or phrase"});
  await field.fill(query);
  const start = now();
  await field.press("Enter");
  await f.locator(".lines-list .is-node").first().waitFor({timeout:120000});
  return seconds(start);
}
async function shot(page, name) {
  await page.screenshot({path:join(output,name+".png"),animations:"disabled"});
}
async function noOverflow(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (await page.locator("#playground-frame").count()) {
    assert.ok(await frame(page).locator("html").evaluate(el => el.scrollWidth <= innerWidth));
  }
}
try {
  for (const [engine, type] of Object.entries({chromium, firefox, webkit})) {
    const browser = await type.launch({headless:true});
    try {
      const context = await browser.newContext({viewport:{width:1440,height:900}, acceptDownloads:true});
      const page = await context.newPage();
      const errors = [];
      const requests = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("request", req => requests.push(req.url()));
      await landing(page);
      assert.equal(await page.locator("button[data-corpus]").count(),corpora.length);
      assert.ok(!requests.some(url => /\.wasm|\.zip|workbench\.html/.test(url)));
      if(engine==="chromium") await shot(page,"catalogue-light-1440");
      for(const corpus of corpora) {
        try {
        await landing(page);
        const begin = requests.length;
        const open = await enter(page,corpus,true);
        assert.ok(requests.slice(begin).some(url => url.endsWith(corpus.package.file)));
        const f=frame(page);
        const query=corpus.language==="pt"?"de":"the";
        if(engine==="chromium"&&corpus.id==="british-english") await shot(page,"british-corpus-light-1440");
        const firstSearch=await search(page,query);
        if(engine==="chromium"&&["british-english","machado"].includes(corpus.id)) await shot(page,corpus.id+"-search-light-1440");
        await f.locator(".lines-list").focus();
        await f.locator(".lines-list").press("ArrowDown");
        // The first line is an option and the adjoining reader credits its source.
        await f.locator(".lines-list .line").first().click();
        await f.locator(".search-reader:not([hidden]) article:not([aria-busy])").waitFor({timeout:60000});
        await f.getByRole("button",{name:"Close the text"}).click();
        const collStart=now();
        await f.getByRole("tab",{name:"Collocates"}).click();
        await f.getByRole("button",{name:"Save SVG: collocates"}).waitFor({timeout:120000});
        const collocates=seconds(collStart);
        await f.getByRole("tab",{name:"Dispersion"}).click();
        const save=f.getByRole("button",{name:"Save SVG: dispersion"});
        await save.waitFor({timeout:120000});
        const downloadPromise=page.waitForEvent("download");
        await save.click();
        const saved=await downloadPromise;
        assert.ok(saved.suggestedFilename().endsWith(".svg"));
        await f.locator('[data-view="words"]').click();
        if(engine==="chromium"&&corpus.id==="british-english") {
          await f.locator(".words-table tbody tr").first().waitFor();
          await shot(page,"british-words-light-1440");
        }
        const lemmaStart=now();
        await f.getByRole("tab",{name:"Lemmas",exact:true}).click();
        await f.locator(".words-table[aria-label='Lemma'] tbody tr").first().waitFor({timeout:120000});
        const lemmas=seconds(lemmaStart);
        await f.locator('[data-view="search"]').click();
        await f.getByRole("tab",{name:"Lines"}).click();
        await f.locator(".lines-list .is-node").first().waitFor();
        const beforeReload=requests.length;
        const reloadStart=now();
        await page.reload();
        await opened(page);
        await frame(page).locator(".lines-list .is-node").first().waitFor({timeout:120000});
        const reopen=seconds(reloadStart);
        assert.ok(!requests.slice(beforeReload).some(url=>url.endsWith(corpus.package.file)));
        const memory=engine==="chromium" ? await page.evaluate(()=>performance.memory?.usedJSHeapSize??null) : null;
        timings.push({engine,corpus:corpus.id,openWithLocalDownload:open,reopenWithSearch:reopen,firstSearch,collocates,lemmas,jsHeapBytes:memory,texts:corpus.analysis.texts,tokens:corpus.analysis.tokens,types:corpus.analysis.types});
        await writeFile(join(output,"timings.json"),JSON.stringify(timings,null,2));
        for(const width of [390,760,1024,1440]) {
          await page.setViewportSize({width,height:900});
          await noOverflow(page);
          if(engine==="chromium"&&["british-english","machado"].includes(corpus.id)&&width===390) await shot(page,corpus.id+"-search-light-390");
        }
        if(engine==="chromium"&&["british-english","machado"].includes(corpus.id)) {
          await frame(page).locator("#theme-toggle").click();
          await shot(page,corpus.id+"-search-dark-1440");
          await frame(page).locator("#theme-toggle").click();
        }
        await frame(page).locator("#playground-close").click();
        await page.locator("#playground-frame").waitFor({state:"detached"});
        assert.equal(errors.join("\n"),"");
        console.log(engine,corpus.id,JSON.stringify(timings.at(-1)));
        } catch(error) {
          failures.push({engine,corpus:corpus.id,error:String(error),pageErrors:[...errors]});
          await shot(page,engine+"-"+corpus.id+"-failure").catch(()=>{});
          console.error(engine,corpus.id,String(error),errors);
          errors.length=0;
        }
      }
      await landing(page);
      await page.locator("#own-language").selectOption("en");
      await page.locator("#own-files-button:not([disabled])").waitFor({timeout:120000});
      const selected=requests.length;
      await page.locator("#own-files").setInputFiles([
        {name:"one.txt",mimeType:"text/plain",buffer:Buffer.from("The garden is green. The fox runs.")},
        {name:"two.html",mimeType:"text/html",buffer:Buffer.from("<html><body>The house is little.</body></html>")},
        {name:"excluded.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4")},
      ]);
      await opened(page);
      assert.ok((await frame(page).locator("#status-bar").innerText()).includes("excluded.pdf"));
      await search(page,"the");
      assert.deepEqual(requests.slice(selected),[]);
      if(engine==="chromium") {
        await shot(page,"own-texts-light-1440");
        await page.setViewportSize({width:390,height:844});
        await shot(page,"own-texts-light-390");
      }
      await page.reload();
      await page.locator("#playground-frame").waitFor({state:"detached"});
      assert.equal(errors.join("\n"),"");
      await context.close();
      const fixture=corpora[0];
      if(process.env.PLAYGROUND_BENCHMARK!=="1") {
        const noStorage=await browser.newContext();
        await noStorage.addInitScript(()=>Object.defineProperty(window,"indexedDB",{get(){throw Error("Storage blocked");}}));
        const storagePage=await noStorage.newPage();
        await landing(storagePage);
        // A corrupted transfer must never become a usable corpus.
        await storagePage.route("**/"+fixture.package.file, route=>route.fulfill({body:"corrupt"}));
        await storagePage.locator(`button[data-corpus="${fixture.id}"]`).click();
        await storagePage.locator("#playground-status").filter({hasText:"The corpus could not be downloaded. Try again"}).waitFor();
        await storagePage.unroute("**/"+fixture.package.file);
        await enter(storagePage,fixture);
        await noStorage.close();
      }
    } finally { await browser.close(); }
  }
} finally {
  await writeFile(join(output,"failures.json"),JSON.stringify(failures,null,2));
  await writeFile(join(output,"timings.json"),JSON.stringify(timings,null,2));
  server.close();
}

assert.deepEqual(failures, [], "Browser checks failed");
