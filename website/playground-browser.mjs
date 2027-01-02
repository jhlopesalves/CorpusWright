/** Browser checks of staged files. A private benchmark can supply real packages instead of fixtures. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat, mkdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { resolve, extname, join, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { serveCorpora } from "./staged-corpora.mjs";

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
// Linux runner: sum the RSS of the harness and its browser descendants.
// RSS can double-count shared pages and is not the size of the Wasm heap.
function processTreeRss() {
  const ps=spawnSync("ps",["-eo","pid=,ppid=,rss="],{encoding:"utf8"});
  if(ps.status!==0)return null;
  const rows=ps.stdout.trim().split("\n").map(line=>line.trim().split(/\s+/).map(Number));
  const descendants=new Set([process.pid]);
  let changed=true;
  while(changed){
    changed=false;
    for(const [pid,parent] of rows)if(descendants.has(parent)&&!descendants.has(pid)){descendants.add(pid);changed=true;}
  }
  return rows.filter(([pid])=>descendants.has(pid)).reduce((sum,row)=>sum+row[2]*1024,0);
}
const seconds = start => (now() - start) / 1000;
const frame = page => page.frameLocator("#playground-frame");
async function opened(page) {
  await frame(page).locator('[data-view="corpus"]:not([disabled])').waitFor({timeout:120000});
}
async function landing(page) {
  await page.goto(address);
  await page.locator(".corpus-item button[data-corpus]").first().waitFor();
}
async function enter(page, corpus, keyboard=false) {
  const start = now();
  const trigger = page.locator(`button[data-corpus="${corpus.id}"]`);
  if (keyboard) { await trigger.focus(); await trigger.press("Enter"); }
  else await trigger.click();
  await opened(page);
  await frame(page).locator("#playground-cover").waitFor({state:"hidden"});
  assert.equal(await frame(page).locator("#playground-close").innerText(),"Playground");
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
  await page.screenshot({path:join(output,name+".png"),animations:"disabled",fullPage:name.startsWith("catalogue")});
}
async function noOverflow(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (await page.locator("#playground-frame").count()) {
    assert.ok(await frame(page).locator("html").evaluate(el => el.scrollWidth <= innerWidth));
  }
}
try {
  for (const [engine, type] of Object.entries({chromium, firefox, webkit})) {
    if(process.env.PLAYGROUND_BROWSER_ENGINE && process.env.PLAYGROUND_BROWSER_ENGINE!==engine)continue;
    const browser = await type.launch({headless:true,...(engine==="chromium"&&process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
    try {
      const context = await serveCorpora(await browser.newContext({viewport:{width:1440,height:900}, acceptDownloads:true}),stage);
      const page = await context.newPage();
      const errors = [];
      const requests = [];
      page.on("pageerror", e => errors.push(e.message));
      const diagnostics = [];
      page.on("console", message => {
        if (message.type() === "error") diagnostics.push(message.text());
      });
      page.on("requestfailed", request => diagnostics.push(`${request.url()}: ${request.failure()?.errorText}`));
      page.on("request", req => requests.push(req.url()));
      await landing(page);
      assert.equal(await page.locator("button[data-corpus]").count(),corpora.length);
      assert.ok(!requests.some(url => /\.wasm|\.zip|workbench\.html/.test(url)));
      const about=page.locator(".corpus-name").first();
      await about.click();
      await page.locator(".corpus-details:not([hidden]) tfoot").filter({hasText:"Whole corpus"}).waitFor();
      if(engine==="chromium") {
        await shot(page,"catalogue-light-1440");
        await page.locator(".theme").click();
        await shot(page,"catalogue-dark-1440");
        await page.setViewportSize({width:390,height:844});
        await shot(page,"catalogue-dark-390");
        await page.locator(".theme").click();
        await shot(page,"catalogue-light-390");
        await noOverflow(page);
        await page.setViewportSize({width:1440,height:900});
      }
      for(const corpus of corpora) {
        const baselineRss=processTreeRss()??0;
        let peakRss=baselineRss;
        diagnostics.length=0;
        const sample=setInterval(()=>{peakRss=Math.max(peakRss,processTreeRss()??0);},250);
        try {
        await landing(page);
        const begin = requests.length;
        let transferFinished=null;
        const transferListener=async response=>{
          if(response.url().endsWith(corpus.package.file)){
            await response.finished();transferFinished=now();
          }
        };
        page.on("response",transferListener);
        const open = await enter(page,corpus,true);
        page.off("response",transferListener);
        assert.notEqual(transferFinished,null,"Corpus transfer did not finish");
        const openAfterTransfer=seconds(transferFinished);
        // Close and reopen before issuing a search, measuring cached opening separately.
        await frame(page).locator("#playground-close").click();
        await page.locator("#playground-frame").waitFor({state:"detached"});
        const cachedStart=requests.length;
        const reopen=await enter(page,corpus);
        assert.ok(!requests.slice(cachedStart).some(url=>url.endsWith(corpus.package.file)));
        assert.ok(requests.slice(begin).some(url => url.endsWith(corpus.package.file)));
        const f=frame(page);
        const query=corpus.language==="pt"?"de":"the";
        if(engine==="chromium"&&corpus.id==="british-english") {
          await shot(page,"british-corpus-light-1440");
          await f.locator("#theme-toggle").click();
          await shot(page,"british-corpus-dark-1440");
          await page.setViewportSize({width:390,height:844});
          await shot(page,"british-corpus-dark-390");
          await f.locator("#theme-toggle").click();
          await shot(page,"british-corpus-light-390");
          await page.setViewportSize({width:1440,height:900});
        }
        const firstSearch=await search(page,query);
        if(engine==="chromium"&&["british-english","machado"].includes(corpus.id)) await shot(page,corpus.id+"-search-light-1440");
        await f.locator(".lines-list").focus();
        // Keyboard selection opens the adjoining reader, which credits its source.
        await f.locator(".lines-list").press("Enter");
        await f.locator("#search-view .search-reader:not([hidden]) article:not([aria-busy])").waitFor({timeout:60000});
        await page.keyboard.press("Escape");
        await f.locator("#search-view .search-reader").waitFor({state:"hidden"});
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
        assert.equal(await saved.failure(), null);
        const exported = await readFile(await saved.path(), "utf8");
        assert.match(exported, /<svg[\s>]/);
        assert.ok(exported.includes("</svg>"));
        // Compact lemmas are independent of the full Words annotation.
        if(corpus.analysis.lemmas) {
          const since=requests.length;
          await f.locator('[data-view="ngrams"]').click();
          const field=f.getByRole("textbox",{name:"Phrases"});
          await field.fill(corpus.language==="pt"?"[ser]":"[be]");
          await field.press("Enter");
          await f.getByRole("img",{name:"Frequency of each phrase"}).waitFor({timeout:120000});
          const compactLegend=await f.locator(".ngrams-legend p").allTextContents();
          assert.ok(compactLegend[0].includes("occurrences")||compactLegend[0].includes("occurrence"));
          assert.ok(requests.slice(since).some(url=>url.endsWith(corpus.analysis.lemmas.file)));
          assert.ok(!requests.slice(since).some(url=>url.endsWith(corpus.analysis.annotation.file)));
          if(corpus.analysis.datesComparable) {
            await f.getByRole("tab",{name:"Time",exact:true}).click();
            await f.getByRole("tab",{name:"Time",selected:true}).waitFor();
            await f.locator(".ngrams-stage").getByText(/by date of the texts/).waitFor();
          } else assert.equal(await f.getByRole("tab",{name:"Time",exact:true}).count(),0);
        }
        await f.locator('[data-view="words"]').click();
        if(engine==="chromium"&&corpus.id==="british-english") {
          await f.locator(".words-table tbody tr").first().waitFor();
          await shot(page,"british-words-light-1440");
          await f.locator("#theme-toggle").click();
          await shot(page,"british-words-dark-1440");
          await page.setViewportSize({width:390,height:844});
          await shot(page,"british-words-dark-390");
          await f.locator("#theme-toggle").click();
          await shot(page,"british-words-light-390");
          await page.setViewportSize({width:1440,height:900});
        }
        const lemmaStart=now();
        await f.getByRole("tab",{name:"Lemmas",exact:true}).click();
        await f.locator(".words-table[aria-label='Lemma'] tbody tr").first().waitFor({timeout:120000});
        const lemmas=seconds(lemmaStart);
        await f.locator('[data-view="search"]').click();
        const dispersionHash = `#${corpus.id}/search/${encodeURIComponent(query)}/dispersion`;
        const linesHash = `#${corpus.id}/search/${encodeURIComponent(query)}/lines`;
        // The child posts its route to the containing document. Wait for the
        // address to be committed before testing browser history or reloading.
        await page.waitForURL(url => url.hash === dispersionHash);
        await f.getByRole("tab",{name:"Concordance"}).click();
        await page.waitForURL(url => url.hash === linesHash);
        await f.locator(".lines-list .is-node").first().waitFor();
        await page.goBack();
        await page.waitForURL(url => url.hash === dispersionHash);
        await f.getByRole("tab",{name:"Dispersion",selected:true}).waitFor();
        await page.goForward();
        await page.waitForURL(url => url.hash === linesHash);
        await f.locator(".lines-list .is-node").first().waitFor();
        const beforeReload=requests.length;
        const reloadStart=now();
        await page.reload();
        await opened(page);
        await frame(page).locator(".lines-list .is-node").first().waitFor({timeout:120000});
        const searchReload=seconds(reloadStart);
        assert.ok(!requests.slice(beforeReload).some(url=>url.endsWith(corpus.package.file)));
        // N-grams uses the same real index and the same text choice.
        const nf=frame(page);
        await nf.locator('[data-view="ngrams"]').click();
        const phrases=nf.getByRole("textbox",{name:"Phrases"});
        await phrases.fill(query+", "+query);
        await phrases.press("Enter");
        await nf.getByRole("img",{name:"Frequency of each phrase"}).waitFor({timeout:120000});
        const phraseRows=await nf.locator(".ngrams-legend p").allTextContents();
        assert.equal(phraseRows.length,2);
        assert.equal(phraseRows[0],phraseRows[1]);
        await nf.getByRole("tab",{name:"Dispersion",exact:true}).click();
        await nf.getByRole("img",{name:"Places of each phrase in the corpus"}).waitFor();
        const ngramSvg=page.waitForEvent("download");
        await nf.getByRole("button",{name:"Save SVG",exact:true}).click();
        assert.match(await readFile(await (await ngramSvg).path(),"utf8"),/<svg[\s>]/);
        await nf.getByRole("tab",{name:"Concordance",exact:true}).click();
        await nf.locator(".ngrams-line").first().waitFor();
        await nf.locator(".ngrams-line").first().click();
        await nf.locator("#ngrams-view .search-reader:not([hidden]) article:not([aria-busy])").waitFor();
        await page.keyboard.press("Escape");
        await nf.locator("#ngrams-view .search-reader").waitFor({state:"hidden"});
        await nf.locator(".ngrams-help-button").click();
        await nf.locator(".ngrams-help:not([hidden])").waitFor();
        await page.keyboard.press("Escape");
        await nf.locator(".ngrams-help").waitFor({state:"hidden"});
        await nf.getByRole("tab",{name:"Statistics",exact:true}).click();
        await nf.locator(".ngrams-scroll table").first().waitFor();
        await page.setViewportSize({width:390,height:844});
        await noOverflow(page);
        await page.setViewportSize({width:1440,height:900});
        await nf.locator('[data-view="search"]').click();
        await nf.locator(".lines-list .is-node").first().waitFor();
        const memory=engine==="chromium" ? await page.evaluate(()=>performance.memory?.usedJSHeapSize??null) : null;
        timings.push({engine,corpus:corpus.id,openWithLocalDownload:open,openAfterTransfer,reopen,searchReload,firstSearch,collocates,lemmas,jsHeapBytes:memory,baselineProcessTreeRssBytes:baselineRss,peakProcessTreeRssBytes:peakRss,peakProcessTreeRssIncreaseBytes:peakRss-baselineRss,texts:corpus.analysis.texts,tokens:corpus.analysis.tokens,types:corpus.analysis.types});
        await writeFile(join(output,"timings.json"),JSON.stringify(timings,null,2));
        for(const width of [390,760,1024,1440]) {
          await page.setViewportSize({width,height:900});
          await noOverflow(page);
          if(engine==="chromium"&&["british-english","machado"].includes(corpus.id)&&width===390) await shot(page,corpus.id+"-search-light-390");
        }
        if(engine==="chromium"&&["british-english","machado"].includes(corpus.id)) {
          await frame(page).locator("#theme-toggle").click();
          await shot(page,corpus.id+"-search-dark-1440");
          await page.setViewportSize({width:390,height:844});
          await shot(page,corpus.id+"-search-dark-390");
          await frame(page).locator("#theme-toggle").click();
          await page.setViewportSize({width:1440,height:900});
        }
        await frame(page).locator("#playground-close").click();
        await page.locator("#playground-frame").waitFor({state:"detached"});
        assert.equal(errors.join("\n"),"");
        assert.deepEqual(diagnostics, []);
        console.log(engine,corpus.id,JSON.stringify(timings.at(-1)));
        } catch(error) {
          failures.push({engine,corpus:corpus.id,error:String(error),pageErrors:[...errors],diagnostics:[...diagnostics]});
          await shot(page,engine+"-"+corpus.id+"-failure").catch(()=>{});
          console.error(engine,corpus.id,String(error),errors,diagnostics);
          errors.length=0;
        } finally {clearInterval(sample);}
      }
      diagnostics.length=0;
      await landing(page);
      await page.getByRole("tab",{name:"Texts from this computer"}).click();
      await page.locator('[data-own-language="en"]').click();
      await page.locator("#own-files-button:not([disabled])").waitFor({timeout:120000});
      const selected=requests.length;
      await page.locator("#own-files").setInputFiles([
        {name:"one.txt",mimeType:"text/plain",buffer:Buffer.from("The garden is green. The fox runs.")},
        {name:"two.html",mimeType:"text/html",buffer:Buffer.from("<html><body>The house is little.</body></html>")},
        {name:"excluded.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4")},
        {name:"talk.txt",mimeType:"text/plain",buffer:Buffer.from("Ana: The garden, Rui.\nRui: Yes.\n".repeat(6))},
      ]);
      await opened(page);
      await frame(page).locator("#status-bar").filter({hasText:"excluded.pdf"}).waitFor();
      const speakers=frame(page).locator("#speaker-bar");
      const total=async(tokens)=>frame(page).locator("#corpus-view").getByText(new RegExp(`\\b${tokens} tokens`)).first().waitFor();
      assert.match(await speakers.innerText(),/^Speaker labels found in 1 of 3 texts: Ana and Rui\./);
      await total(47);
      await speakers.getByRole("button",{name:"Leave them out of every count",exact:true}).click();
      await total(35);
      assert.match(await speakers.innerText(),/^Not counted: Ana and Rui\./);
      await search(page,"rui");
      await frame(page).locator("#search-view").getByText("6 occurrences in 1 of 3 texts.").waitFor();
      assert.equal(await frame(page).locator("#search-view .line").first().locator(".speaker-label").first().innerText(),"Ana:");
      await search(page,"the");
      assert.deepEqual(requests.slice(selected),[]);
      if(engine==="chromium") {
        await shot(page,"own-texts-light-1440");
        await frame(page).locator("#theme-toggle").click();
        await shot(page,"own-texts-dark-1440");
        await page.setViewportSize({width:390,height:844});
        await shot(page,"own-texts-dark-390");
        await frame(page).locator("#theme-toggle").click();
        await shot(page,"own-texts-light-390");
      }
      await frame(page).locator('[data-view="keyness"]').click();
      await frame(page).getByText("Keyness compares two groups of texts. This corpus has no subcorpora.").waitFor();
      assert.deepEqual(requests.slice(selected),[]);
      await page.reload();
      await page.locator("#playground-frame").waitFor({state:"detached"});
      // An invented, unannotated local project within the marking limits.
      const localDirectory=await mkdtemp(join(tmpdir(),"cw-keywords-"));
      try {
        for(const side of ["a","b"]){
          await mkdir(join(localDirectory,side));
          for(let i=0;i<20;i++)await writeFile(join(localDirectory,side,i+".txt"),
            (side==="a"?"yes alpha common the garden garden garden garden ":"no beta common the garden ").repeat(20+i)+"garden ".repeat(i%3));
        }
        await page.getByRole("tab",{name:"Texts from this computer"}).click();
        await page.locator('[data-own-language="en"]').click();
        await page.locator("#own-folder-button:not([disabled])").waitFor({timeout:120000});
        const startLocal=requests.length;
        await page.locator("#own-folder").setInputFiles(localDirectory);
        await opened(page);
        const k=frame(page);
        const checkFullShuffles=async()=>{
          const caption=k.locator(".key-caption").filter({hasText:"In 10 full comparisons of shuffled texts"});
          await caption.waitFor({timeout:120000});
          const match=(await caption.innerText()).match(/numbers of key words were ([\d, ]+) \(([^)]+) on average\)/);
          assert.ok(match,"The caption names the ten full comparisons and lists their counts");
          const counts=match[1].split(", ").map(value=>Number(value.replaceAll(",","")));
          assert.equal(counts.length,10);
          assert.ok(counts.every(value=>Number.isInteger(value)&&value>=0));
        };
        await k.getByRole("button",{name:"Compare subcorpora",exact:true}).click();
        await k.locator(".key-caption").filter({hasText:/key words among/}).waitFor({timeout:120000});
        await k.locator(".key-tools").getByRole("button",{name:"Table",exact:true}).click();
        await k.locator("tr[data-key-row]").first().waitFor();
        const word=await k.locator("tr[data-key-row]").first().getAttribute("data-key-row");
        await k.locator("tr[data-key-row]").first().locator("button").click();
        await k.locator(".key-summary h2").filter({hasText:word}).waitFor();
        await k.locator(".key-tools").getByRole("button",{name:"Estimates",exact:true}).click();
        await checkFullShuffles();
        // Change the groups and view, then restore the previous comparison.
        const old=page.url();
        await k.getByRole("combobox",{name:"Group",exact:true}).selectOption({label:"b"});
        await checkFullShuffles();
        await page.waitForURL(url=>url.href!==old);
        await page.goBack();
        await k.getByRole("combobox",{name:"Group",exact:true}).locator("option:checked").filter({hasText:/^a$/}).waitFor({state:"attached"});
        await checkFullShuffles();
        // The texts of the visitor have no annotation in the Playground.
        await k.getByRole("tab",{name:"Key parts of speech",exact:true}).click();
        await k.getByText("Lemmas and parts of speech are available in the desktop application.").waitFor();
        assert.deepEqual(requests.slice(startLocal),[]);
      } finally {
        await rm(localDirectory,{recursive:true,force:true});
      }
      await page.reload();
      await page.locator("#playground-frame").waitFor({state:"detached"});
      assert.equal(errors.join("\n"),"");
      assert.deepEqual(diagnostics, []);
      await context.close();
      const fixture=corpora[0];
      if(process.env.PLAYGROUND_BENCHMARK!=="1") {
        const noStorage=await serveCorpora(await browser.newContext(),stage);
        await noStorage.addInitScript(()=>Object.defineProperty(window,"indexedDB",{get(){throw Error("Storage blocked");}}));
        const storagePage=await noStorage.newPage();
        await landing(storagePage);
        // A valid transfer whose catalogue counts precede the tokenisation change.
        const cataloguePattern="**/corpuswright-corpora/catalogue.json";
        await storagePage.route(cataloguePattern,route=>{
          const older=structuredClone(corpora);
          older[0].analysis.tokens++;
          return route.fulfill({json:{format:1,corpora:older}});
        });
        await landing(storagePage);
        await storagePage.locator(`button[data-corpus="${fixture.id}"]`).click();
        await storagePage.locator("#playground-status").filter({hasText:"The corpus was downloaded, but its counts differ from the catalogue. The catalogue needs updating."}).waitFor();
        await storagePage.unroute(cataloguePattern);
        // A correctly downloaded annotation, with a manifest from the old tokeniser.
        const oldAnnotation=JSON.parse(gunzipSync(await readFile(join(stage,"corpuswright-corpora",fixture.analysis.annotation.file))));
        oldAnnotation.manifest.tokenization.version="1";
        const raw=Buffer.from(JSON.stringify(oldAnnotation));
        const compressed=gzipSync(raw);
        const older=structuredClone(corpora);
        Object.assign(older[0].analysis.annotation,{bytes:compressed.length,uncompressedBytes:raw.length,sha256:createHash("sha256").update(compressed).digest("hex")});
        const annotationPattern="**/"+fixture.analysis.annotation.file;
        await storagePage.route(cataloguePattern,route=>route.fulfill({json:{format:1,corpora:older}}));
        await storagePage.route(annotationPattern,route=>route.fulfill({body:compressed}));
        await landing(storagePage);
        await enter(storagePage,older[0]);
        await frame(storagePage).locator('[data-view="words"]').click();
        for(const unit of ["Lemmas","Parts of speech"]){
          await frame(storagePage).getByRole("tab",{name:unit,exact:true}).click();
          await frame(storagePage).getByText("The downloaded annotation does not match this version of the corpus. It needs updating.",{exact:true}).waitFor();
        }
        await storagePage.unroute(cataloguePattern);
        await storagePage.unroute(annotationPattern);
        await landing(storagePage);
        // A corrupted transfer must never become a usable corpus.
        await storagePage.route("**/"+fixture.package.file, route=>route.fulfill({body:"corrupt"}));
        await storagePage.locator(`button[data-corpus="${fixture.id}"]`).click();
        await storagePage.locator("#playground-status").filter({hasText:"The corpus could not be downloaded. Try again"}).waitFor();
        await storagePage.unroute("**/"+fixture.package.file);
        await landing(storagePage);
        await storagePage.route("**/"+fixture.package.file, route=>route.abort("failed"));
        await storagePage.locator(`button[data-corpus="${fixture.id}"]`).click();
        await storagePage.locator("#playground-status").filter({hasText:"The corpus could not be downloaded. Try again"}).waitFor();
        await storagePage.unroute("**/"+fixture.package.file);
        await landing(storagePage);
        await enter(storagePage,fixture);
        if(fixture.analysis.lemmas) {
          const pattern="**/"+fixture.analysis.lemmas.file;
          await storagePage.route(pattern, route=>route.fulfill({body:"corrupt"}));
          const sf=frame(storagePage);
          await sf.locator('[data-view="ngrams"]').click();
          const field=sf.getByRole("textbox",{name:"Phrases"});
          await field.fill("[be], the");await field.press("Enter");
          const retry=sf.getByRole("button",{name:"Try again",exact:true});
          await retry.waitFor();
          await sf.locator(".ngrams-legend p").filter({hasText:/the.*occurrence/}).waitFor();
          await storagePage.unroute(pattern);
          await retry.click();
          await sf.locator(".ngrams-legend p").filter({hasText:/\[be\].*occurrence/}).waitFor();
          assert.equal(await retry.count(),0);
          const directHash=`#${fixture.id}/ngrams/${encodeURIComponent("[be], the")}/statistics`;
          await storagePage.goto(address+directHash);
          await opened(storagePage);
          await sf.getByRole("tab",{name:"Statistics",selected:true}).waitFor();
          await sf.locator(".ngrams-scroll table").first().waitFor();
        }
        await noStorage.close();
        const extra=corpora.find(c=>c.id==="fixture-en-extra");
        if(extra) {
          const groupContext=await serveCorpora(await browser.newContext(),stage);
          const groupPage=await groupContext.newPage();
          await landing(groupPage);await enter(groupPage,fixture);
          const gf=frame(groupPage);
          await gf.locator("#app-menu-button").click();
          assert.equal(await gf.locator("[data-ngram-group]").count(),0);
          await gf.locator("#app-menu-button").click();
          await gf.locator('[data-view="ngrams"]').click();
          const groupField=gf.getByRole("textbox",{name:"Phrases"});
          await groupField.fill("the");await groupField.press("Enter");
          await gf.getByRole("img",{name:"Frequency of each phrase"}).waitFor();
          const choose=async language=>{
            await gf.locator("#app-menu-button").click();
            await gf.locator(`[data-ngram-group="${language}"]`).click();
          };
          // A cancelled transfer leaves the original corpus and its query open.
          await groupPage.route("**/"+extra.package.file, async route=>{
            await new Promise(resolve=>setTimeout(resolve,1500));
            await route.fallback().catch(()=>{});
          });
          await choose("en");
          await gf.locator("#playground-cover").getByRole("button",{name:"Cancel",exact:true}).click();
          await gf.locator("#app-menu-project").filter({hasText:fixture.name}).waitFor();
          await groupField.waitFor();
          await groupPage.unroute("**/"+extra.package.file);
          await choose("en");
          await gf.locator("#app-menu-project").filter({hasText:"All English corpora"}).waitFor();
          await gf.getByRole("img",{name:"Frequency of each phrase"}).waitFor();
          await gf.getByRole("tab",{name:"Statistics",exact:true}).click();
          await gf.getByRole("row",{name:/All corpora/}).waitFor();
          const total=fixture.analysis.tokens+extra.analysis.tokens;
          assert.match(await gf.getByRole("row",{name:/All corpora/}).innerText(),new RegExp(total.toLocaleString("en-GB")));
          assert.equal(await gf.getByRole("tab",{name:"Time",exact:true}).count(),0);
          await gf.locator("#scope-button").click();
          await gf.locator('#scope-menu [data-scope="0"]').click();
          const selected=fixture.analysis.subcorpora[0].tokens+extra.analysis.tokens;
          await gf.getByRole("row",{name:new RegExp("All corpora.*"+selected.toLocaleString("en-GB"),"s")}).waitFor();
          await groupField.fill("extra @fixture-en-extra");await groupField.press("Enter");
          await gf.getByRole("tab",{name:"Concordance",exact:true}).click();
          await gf.locator(".ngrams-line").first().click();
          const groupReader=gf.locator("#ngrams-view .search-reader:not([hidden])");
          await groupReader.locator("article:not([aria-busy])").waitFor();
          assert.match(await groupReader.locator("header").innerText(),/Invented text from Fixture en extra/);
          assert.match(await groupReader.locator("article").innerText(),/extra garden|extra fox|extra tree/);
          await groupPage.keyboard.press("Escape");
          await groupPage.waitForURL(url=>url.hash.endsWith("/concordance/en"));
          await gf.locator('[data-view="search"]').click();
          await gf.locator("#app-menu-project").filter({hasText:fixture.name}).waitFor();
          // The history has to hold the search before it can be left.
          await groupPage.waitForURL(url=>url.hash.includes("/search"));
          await groupPage.goBack();
          await gf.locator("#app-menu-project").filter({hasText:"All English corpora"}).waitFor();
          await gf.locator(".ngrams-line").first().waitFor();
          await choose("pt");
          await gf.locator("#app-menu-project").filter({hasText:"All Portuguese corpora"}).waitFor();
          await groupField.fill("café");await groupField.press("Enter");
          await gf.getByRole("tab",{name:"Statistics",exact:true}).click();
          await gf.locator(".ngrams-scroll table").first().waitFor();
          assert.match(await gf.locator(".ngrams-legend").innerText(),/occurrences/);
          await gf.locator('[data-view="corpus"]').click();
          await gf.locator("#app-menu-project").filter({hasText:fixture.name}).waitFor();
          await gf.locator('[data-view="ngrams"]').click();
          await groupField.fill("the");await groupField.press("Enter");
          await gf.getByRole("tab",{name:"Statistics",exact:true}).click();
          await gf.locator(".ngrams-scroll table").first().waitFor();
          assert.equal(await gf.getByRole("row",{name:/All corpora/}).count(),0);
          await groupContext.close();
          // A missing lemma map must not yield partial group counts.
          const missingContext=await serveCorpora(await browser.newContext(),stage);
          const missingPage=await missingContext.newPage();
          await missingPage.route("**/"+extra.analysis.lemmas.file, route=>route.fulfill({body:"corrupt"}));
          await landing(missingPage);await enter(missingPage,fixture);
          const mf=frame(missingPage);
          await mf.locator('[data-view="ngrams"]').click();
          const mixed=mf.getByRole("textbox",{name:"Phrases"});
          await mixed.fill("[be], the");await mixed.press("Enter");
          await mf.locator("#app-menu-button").click();
          await mf.locator('[data-ngram-group="en"]').click();
          const again=mf.getByRole("button",{name:"Try again",exact:true});
          await again.waitFor();
          await mf.locator(".ngrams-legend p").filter({hasText:/the.*occurrence/}).waitFor();
          assert.doesNotMatch(await mf.locator(".ngrams-legend p").first().innerText(),/occurrences?/);
          await mf.getByRole("tab",{name:"Neighbouring words",exact:true}).click();
          await mf.locator(".ngrams-duo").waitFor();
          await missingPage.unroute("**/"+extra.analysis.lemmas.file);
          await again.click();
          await mf.locator(".ngrams-legend p").filter({hasText:/\[be\].*occurrence/}).waitFor();
          assert.equal(await again.count(),0);
          await missingContext.close();
        }
        const cached=await serveCorpora(await browser.newContext(),stage);
        const first=await cached.newPage(), second=await cached.newPage();
        await Promise.all([landing(first),landing(second)]);
        await Promise.all([enter(first,fixture),enter(second,fixture)]);
        await first.evaluate(async ({id,sha256,bytes})=>{
          const db=await new Promise((resolve,reject)=>{
            const request=indexedDB.open("corpuswright-playground-v1",1);
            request.onsuccess=()=>resolve(request.result);
            request.onerror=()=>reject(request.error);
          });
          await new Promise((resolve,reject)=>{
            const transaction=db.transaction("downloads","readwrite");
            transaction.objectStore("downloads").put({sha256,bytes:new ArrayBuffer(bytes)},id+":texts");
            transaction.oncomplete=resolve; transaction.onerror=()=>reject(transaction.error);
          });
          db.close();
        },{id:fixture.id,sha256:fixture.package.sha256,bytes:fixture.package.bytes});
        await landing(first);
        let repaired=false;
        first.on("request",req=>{if(req.url().endsWith(fixture.package.file)) repaired=true;});
        await enter(first,fixture);
        assert.ok(repaired,"A corrupted cache was not replaced");
        await cached.close();

        const keyboardContext=await serveCorpora(await browser.newContext(),stage);
        const keyboardPage=await keyboardContext.newPage();
        await landing(keyboardPage);
        async function tabTo(test) {
          for (let step=0;step<80;step++) {
            if(await keyboardPage.evaluate(test))return;
            await keyboardPage.keyboard.press("Tab");
          }
          throw Error("Control not reachable by keyboard");
        }
        await tabTo(()=>document.activeElement?.matches("button[data-corpus]"));
        await keyboardPage.keyboard.press("Enter");
        await opened(keyboardPage);
        const kf=frame(keyboardPage);
        await tabTo(()=>document.querySelector("iframe")?.contentDocument?.activeElement?.matches('[data-view="search"]'));
        await keyboardPage.keyboard.press("Enter");
        await tabTo(()=>document.querySelector("iframe")?.contentDocument?.activeElement?.matches('input[role="combobox"]'));
        await keyboardPage.keyboard.type(fixture.language==="pt"?"de":"the");
        await keyboardPage.keyboard.press("Enter");
        await kf.locator(".lines-list .is-node").first().waitFor();
        await keyboardPage.keyboard.press("ArrowDown");
        await kf.locator("#search-view .search-reader:not([hidden]) article:not([aria-busy])").waitFor();
        await keyboardPage.keyboard.press("Escape");
        await kf.locator("#search-view .search-reader").waitFor({state:"hidden"});
        await kf.locator("#settings-button").click();
        await kf.locator('button[data-setting="contrast"][data-value="high"]').click();
        assert.match(await kf.locator("html").getAttribute("data-theme"),/^high-contrast/);
        assert.equal(await kf.locator('button[data-setting="contrast"][data-value="high"]').getAttribute("aria-pressed"),"true");
        await shot(keyboardPage,engine+"-high-contrast");
        await kf.locator(".settings-close").click();
        await tabTo(()=>document.querySelector("iframe")?.contentDocument?.activeElement?.matches('#playground-close'));
        await keyboardPage.keyboard.press("Enter");
        await keyboardPage.locator("#playground-frame").waitFor({state:"detached"});
        assert.ok(await keyboardPage.evaluate(()=>document.activeElement?.matches("button[data-corpus]")));
        await keyboardContext.close();
      }
    } finally { await browser.close(); }
  }
} finally {
  await writeFile(join(output,"failures.json"),JSON.stringify(failures,null,2));
  await writeFile(join(output,"timings.json"),JSON.stringify(timings,null,2));
  server.close();
}

assert.deepEqual(failures, [], "Browser checks failed");
