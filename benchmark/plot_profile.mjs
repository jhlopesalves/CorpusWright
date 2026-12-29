/** Execute the unchanged production SVG plot in headless Chrome with CDP. */
import {spawn,execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync} from "node:fs";
import {tmpdir,cpus,totalmem,platform,release} from "node:os";
import {fileURLToPath,pathToFileURL} from "node:url";
import {join} from "node:path";

const root=fileURLToPath(new URL(".",import.meta.url));
const material=join(root,"material");
const temp=mkdtempSync(join(tmpdir(),"cw-plot-"));
const output=join(temp,"bundle.js");
execFileSync(join(root,"../apps/desktop/node_modules/.bin/esbuild"),
  [join(root,"plot_profile.ts"),"--bundle","--format=iife","--outfile="+output]);
const fixture=readFileSync(join(material,"plot-fixture.json"),"utf8").replace(/</g,"\\u003c");
const source='<html><head><style>:root{--cw-font-reading:serif;--cw-font-scale:1}svg{width:1100px;height:650px}</style></head><body><div id="plot"></div><pre id="result"></pre><script type="application/json" id="fixture">'+fixture+'</script><script>'+readFileSync(output,"utf8")+'</script></body></html>';
const page=join(temp,"profile.html");writeFileSync(page,source);
const chrome=process.env.CHROME_BIN||"google-chrome";
const child=spawn(chrome,["--headless=new","--no-sandbox","--disable-dev-shm-usage","--remote-debugging-port=0","--user-data-dir="+join(temp,"profile"),"about:blank"],{stdio:"ignore"});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let maxRSS=0,monitor=null;
try {
  const profile=join(temp,"profile","DevToolsActivePort");
  let port;
  for(let i=0;i<100;i++){try{port=readFileSync(profile,"utf8").split("\n")[0];break;}catch{} await sleep(100);}
  if(!port)throw new Error("Chrome could not start a CDP session");
  const pages=await fetch("http://127.0.0.1:"+port+"/json/list").then(r=>r.json());
  const ws=new WebSocket(pages.find(p=>p.type==="page").webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.addEventListener("open",resolve,{once:true}); ws.addEventListener("error",reject,{once:true});});
  let next=1;const pending=new Map();
  ws.addEventListener("message",event=>{const data=JSON.parse(event.data);if(data.id&&pending.has(data.id)){pending.get(data.id)(data);pending.delete(data.id);}});
  function call(method,params={}){const id=next++;return new Promise(resolve=>{pending.set(id,resolve);ws.send(JSON.stringify({id,method,params}));});}
  monitor=setInterval(()=>{
    try{
      const lines=execFileSync("ps",["-eo","pid=,ppid=,rss="],{encoding:"utf8"}).trim().split("\n").map(line=>line.trim().split(/\s+/).map(Number));
      const ids=new Set([child.pid]); let grew=true;
      while(grew){grew=false;for(const [pid,ppid] of lines)if(ids.has(ppid)&&!ids.has(pid)){ids.add(pid);grew=true;}}
      maxRSS=Math.max(maxRSS,lines.filter(([pid])=>ids.has(pid)).reduce((total,row)=>total+row[2],0)*1024);
    }catch{}
  },100);
  await call("Page.navigate",{url:pathToFileURL(page).href});
  let value;
  for(let i=0;i<600;i++){
    const response=await call("Runtime.evaluate",{expression:'document.getElementById("result")?.textContent',returnByValue:true});
    const text=response.result?.result?.value;
    if(text){value=JSON.parse(text);break;}
    await sleep(100);
  }
  ws.close();
  if(!value||value.error)throw new Error(value?.error||"Plot profile timed out");
  const result={...value,peakRSSBytes:maxRSS,logicalCPUs:cpus().length,cpu:cpus()[0].model,totalMemory:totalmem(),platform:platform(),release:release()};
  mkdirSync(join(root,"raw"),{recursive:true});
  writeFileSync(join(root,"raw/X3-pointer.json"),JSON.stringify(result,null,2)+"\n");
  console.log(JSON.stringify(result));
}finally{if(monitor)clearInterval(monitor);child.kill();}
