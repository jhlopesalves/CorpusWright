/** Capture Key words from a staged Playground and a verified, locally staged catalogue. */
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdir,readFile,stat,writeFile} from "node:fs/promises";
import {extname,join,resolve,sep} from "node:path";
import {pathToFileURL} from "node:url";
import {serveCorpora} from "./staged-corpora.mjs";

const [stage,output,examples]=process.argv.slice(2).map(v=>resolve(v));
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const values=JSON.parse(await readFile(examples,"utf8"));
const published=JSON.parse(await readFile(join(stage,"corpuswright-corpora/catalogue.json"),"utf8"));
const local=structuredClone(published);
const british=local.corpora.find(c=>c.id==="british-english");
// Only the private preview uses the core's recomputed counts. No published package is altered.
Object.assign(british.analysis,values.overview);
for(const sub of british.analysis.subcorpora){
  const measured=values.groups.find(g=>g.name===sub.folder);
  assert.ok(measured);
  Object.assign(sub,{tokens:measured.tokens,texts:measured.texts});
}
const types={".html":"text/html",".js":"text/javascript",".css":"text/css",".json":"application/json",".wasm":"application/wasm",".webp":"image/webp",".woff2":"font/woff2"};
const server=createServer(async(req,res)=>{
  try{
    let path=resolve(stage,"."+decodeURIComponent(new URL(req.url,"http://localhost").pathname));
    assert.ok(path.startsWith(stage+sep)||path===stage);
    if((await stat(path)).isDirectory())path=join(path,"index.html");
    const body=await readFile(path);
    res.writeHead(200,{"content-type":types[extname(path)]??"application/octet-stream","content-length":body.length});res.end(body);
  }catch{res.writeHead(404);res.end();}
});
await mkdir(output,{recursive:true});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const address=`http://127.0.0.1:${server.address().port}/CorpusWright/playground/`;
const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}: {})});
const messages=[];
try{
  const context=await browser.newContext({viewport:{width:1200,height:1120},deviceScaleFactor:2,reducedMotion:"reduce"});
  await serveCorpora(context,stage);
  const page=await context.newPage();
  const frame=page.frameLocator("#playground-frame");
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  const caption=()=>frame.locator(".keyness-content > .key-caption");
  const title=()=>frame.locator(".key-summary h2");
  const select=(name,label)=>frame.getByRole("combobox",{name,exact:true}).selectOption({label});
  const view=name=>frame.locator(".key-tools").getByRole("button",{name,exact:true}).click();
  const screenshot=async name=>{
    await frame.locator("#keyness-view").evaluate(async el=>{
      await document.fonts.ready;
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      el.scrollIntoView({block:"start"});
    });
    const panel=frame.locator("#keyness-view"),top=(await panel.boundingBox()).y;
    // Match the documentation crop: question through caption, or through the seventh text row.
    let bottom=1120-28;
    if(name.startsWith("keywords-texts")){
      const row=frame.locator(".key-list-row").nth(6);
      await row.locator(".key-mini svg").waitFor({timeout:120000});
      const box=await row.boundingBox();bottom=box.y+box.height;
    }else if(!name.endsWith("-table")&&!name.endsWith("-texts")){
      const box=await caption().boundingBox();bottom=Math.min(bottom,box.y+box.height);
    }
    await page.screenshot({path:join(output,name+".png"),animations:"disabled",clip:{x:0,y:Math.max(0,top),width:1200,height:Math.max(1,bottom-Math.max(0,top))}});
  };
  // Before any catalogue override, exercise the two real old counts.
  for(const id of ["british-english","amalgum"]){
    await page.goto(address+"#"+id+"/corpus");
    const message=page.locator("#playground-status").filter({hasText:"The corpus was downloaded, but its counts differ from the catalogue. The catalogue needs updating."});
    await message.waitFor({timeout:180000});
    messages.push({id,message:await message.innerText()});
  }
  // Brown's published counts match; the annotation does not.
  await page.goto(address+"#brown/words//lemmas");
  const stale=frame.getByText("The downloaded annotation does not match this version of the corpus. It needs updating.",{exact:true});
  await stale.waitFor({timeout:180000});messages.push({id:"brown",message:await stale.innerText()});
  await page.goto(address);
  await page.route("**/corpuswright-corpora/catalogue.json",r=>r.fulfill({json:local}));
  await page.reload();
  await page.goto(address+"#british-english/keyness");
  await caption().filter({hasText:"key words among"}).waitFor({timeout:180000});
  assert.equal(await frame.getByRole("combobox",{name:"Group",exact:true}).locator("option:checked").innerText(),"Science");
  assert.equal(await frame.getByRole("combobox",{name:"Compared with",exact:true}).locator("option:checked").innerText(),"Parliament");
  await select("Compared with","the other texts");
  await caption().filter({hasText:/words compared\./}).waitFor({timeout:180000});
  await frame.locator(".key-legend").filter({hasText:"No marks: the groups have 82 and 440 texts."}).waitFor();
  await title().waitFor();
  for(const name of ["Estimates","Texts","Table","Words"]){
    await view(name);
    if(name==="Words"){
      await frame.locator(".key-poster.neutral").first().waitFor();
      assert.equal(await frame.locator(".key-poster.a,.key-poster.b").count(),0);
      assert.match(await caption().innerText(),/None is marked/);
    }
    await screenshot("unmarked-"+name.toLowerCase());
  }
  const route=encodeURIComponent(JSON.stringify({a:"Fiction",b:"Non-fiction books",view:"estimates",word:"yes"}));
  await page.goto(address+"#british-english/keyness//words/"+route);
  const expected=`${values.result.keyWords.toLocaleString("en-GB")} key words among ${values.result.wordsCompared.toLocaleString("en-GB")}`;
  await caption().filter({hasText:expected}).waitFor({timeout:180000});
  await title().filter({hasText:"yes"}).waitFor();
  await frame.locator(".key-side-host").filter({hasText:"2,000 shuffles"}).waitFor({timeout:180000});
  await caption().filter({hasText:"10 full comparisons"}).waitFor({timeout:180000});
  for(const mode of ["light","dark"]){
    if(mode==="dark")await frame.locator("#theme-toggle").click();
    await view("Estimates");await screenshot("keywords-"+mode);
    await view("Texts");await frame.locator(".key-list-row").first().waitFor();await screenshot("keywords-texts-"+mode);
  }
  assert.deepEqual(errors,[]);
  await writeFile(join(output,"messages.json"),JSON.stringify(messages,null,2)+"\n");
  console.log("Published compatibility failures, default pair and all four unmarked views checked; both themes captured.");
}finally{await browser.close();server.close();}
