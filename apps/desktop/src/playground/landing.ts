/** The website opens a second entry of the application only when a corpus is chosen. */
import { type Corpus, mb, number, readCatalogue, resourceUrl } from "./catalogue";
import { stored } from "./storage";
import { format, initial, parse, type Route } from "./route";

const list=document.getElementById("playground-corpora")!;
const status=document.getElementById("playground-status")!;
const EXAMPLES: Record<string, string[]> = {
  "british-english": ["sort of", "whilst", "rather"],
  oanc: ["you know"], amalgum: ["you can"], "us-presidents": ["freedom"],
  carolina: ["por outro lado"], machado: ["olhos"],
};
let catalogue: Corpus[]=[];
let frame: HTMLIFrameElement | null=null;
let current: Route | null=null;
let opener: HTMLElement | null=null;
let initialized=false;
let localReady=false, localActive=false;
let localRoute=initial("local");
const localLanguage=document.getElementById("own-language") as HTMLSelectElement;
const localStatus=document.getElementById("own-status")!;
const fileButton=document.getElementById("own-files-button") as HTMLButtonElement;
const folderButton=document.getElementById("own-folder-button") as HTMLButtonElement;
const filesInput=document.getElementById("own-files") as HTMLInputElement;
const folderInput=document.getElementById("own-folder") as HTMLInputElement;
const drop=document.getElementById("own-drop")!;
function localButtons(enabled:boolean){fileButton.disabled=folderButton.disabled=!enabled;}
function prepareLocal(){
  if(!localLanguage.value)return;
  if(frame)close(false);
  localActive=true;localReady=false;localButtons(false);
  localRoute=initial("local");
  localStatus.textContent="Loading";
  frame=element("iframe");frame.id="playground-frame";frame.className="is-preparing";frame.title="Texts from this computer";
  frame.src=new URL("./runtime/playground-workbench.html",location.href).href;
  document.body.append(frame);
}
localLanguage.addEventListener("change",()=>{if(localLanguage.value)prepareLocal();else{close(false);localButtons(false);}});
fileButton.addEventListener("click",()=>filesInput.click());
folderButton.addEventListener("click",()=>folderInput.click());
async function localFiles(files: Array<{file:File;name:string}>) {
  if(!localReady||!frame||!files.length)return;
  if(files.reduce((sum,{file})=>sum+file.size,0)>30_000_000){localStatus.textContent="The files exceed 30 MB.";return;}
  const packed:Array<{name:string;bytes:ArrayBuffer}>=[], rejected:string[]=[];
  for(const {file,name} of files){
    if(!/\.(txt|html?|docx)$/i.test(name)||file.size===0){rejected.push(name);continue;}
    try{packed.push({name,bytes:await file.arrayBuffer()});}catch{rejected.push(name);}
  }
  if(!packed.length){localStatus.textContent=`Files left out: ${rejected.join(", ")}`;return;}
  localReady=false;localButtons(false);
  frame.classList.remove("is-preparing");
  document.body.classList.add("playground-opened");
  current=localRoute;history.pushState(null,"",format(localRoute));
  frame.contentWindow?.postMessage({kind:"loadLocal",language:localLanguage.value,files:packed,rejected,route:localRoute},location.origin,packed.map(f=>f.bytes));
}
function fromInput(input:HTMLInputElement){void localFiles(Array.from(input.files??[],file=>({file,name:file.webkitRelativePath||file.name})));input.value="";}
filesInput.addEventListener("change",()=>fromInput(filesInput));
folderInput.addEventListener("change",()=>fromInput(folderInput));
drop.addEventListener("dragover",event=>event.preventDefault());
drop.addEventListener("drop",event=>{
  event.preventDefault();if(!localReady)return;
  const entries=Array.from(event.dataTransfer?.items??[]).map(item=>item.webkitGetAsEntry?.()).filter((entry):entry is FileSystemEntry=>!!entry);
  if(!entries.length){void localFiles(Array.from(event.dataTransfer?.files??[],file=>({file,name:file.name})));return;}
  const readEntry=async(entry:FileSystemEntry):Promise<Array<{file:File;name:string}>>=>{
    if(entry.isFile){const file=await new Promise<File>((resolve,reject)=>(entry as FileSystemFileEntry).file(resolve,reject));return [{file,name:entry.fullPath.replace(/^\//,"")}];}
    const reader=(entry as FileSystemDirectoryEntry).createReader(), all:FileSystemEntry[]=[];
    for(;;){const next=await new Promise<FileSystemEntry[]>((resolve,reject)=>reader.readEntries(resolve,reject));if(!next.length)break;all.push(...next);}
    return (await Promise.all(all.map(readEntry))).flat();
  };
  void Promise.all(entries.map(readEntry)).then(groups=>localFiles(groups.flat()),()=>{localStatus.textContent="The folder could not be read.";});
});

function element<K extends keyof HTMLElementTagNameMap>(tag:K, text?:string, className?:string):HTMLElementTagNameMap[K] {
  const node=document.createElement(tag);
  if(text!==undefined) node.textContent=text;
  if(className) node.className=className;
  return node;
}
function link(text:string,address:string|null):HTMLElement {
  if(!address)return element("span",text);
  const a=element("a",text); const url=new URL(address,location.href);
  if(url.protocol==="https:"||url.protocol==="http:"){a.href=url.href;a.target="_blank";a.rel="noopener noreferrer";}
  return a;
}
function details(item:Corpus):HTMLElement {
  const d=element("details"), summary=element("summary","Source and licence");
  const dl=element("dl"); const entry=(key:string,value:Node|string)=>{
    dl.append(element("dt",key),typeof value==="string"?element("dd",value):element("dd"));
    if(typeof value!=="string") dl.lastElementChild!.append(value);
  };
  entry("Source",link(item.source.name,item.source.address));
  entry("Licence",link(item.licence.name,item.licence.address));
  entry("Changes",item.changes); entry("Citation",item.citation);
  const buttons=element("p",undefined,"playground-links"), copy=element("button","Copy citation");
  copy.type="button";copy.addEventListener("click",()=>void navigator.clipboard.writeText(item.citation).then(()=>{copy.textContent="Copied";},()=>{}));
  buttons.append(copy,link("Licence notice",resourceUrl(item.analysis.notice).href),link("Credits of the texts",resourceUrl(item.analysis.credits).href),
    link("Annotation licence notice",resourceUrl(item.analysis.annotation.notice).href));
  if(item.id==="oanc") buttons.append(link("OANC agreement",resourceUrl("oanc/AGREEMENT.txt").href));
  d.append(summary,dl,buttons);return d;
}
function card(item:Corpus, max:number):HTMLElement {
  const article=element("article",undefined,"playground-card");
  const info=element("div"), name=element("h3",item.name);info.append(name,element("p",item.description));
  const examples=EXAMPLES[item.id];
  if(examples){
    const row=element("p","Examples: ","playground-links");
    for(const query of examples){
      const button=element("button",query);
      button.type="button";
      button.addEventListener("click",()=>{
        opener=button;
        location.hash=format({...initial(item.id),view:"search",query,tab:"lines"});
      });
      row.append(button);
    }
    info.append(row);
  }
  const stats=element("div",undefined,"playground-size");
  stats.append(element("p",`${number(item.analysis.texts)} texts, ${number(item.analysis.tokens)} tokens, ${number(item.analysis.types)} types`));
  const strip=element("div",undefined,"playground-strip"), groups=item.analysis.subcorpora,
    bar=element("div",undefined,"playground-strip-inner");bar.style.setProperty("--strip-width",`${100*item.analysis.tokens/max}%`);
  for(const group of groups){
    const part=element("span");part.style.setProperty("--strip-tokens",String(group.tokens));
    part.title=`${group.name}: ${number(group.tokens)} tokens`;bar.append(part);
  }
  strip.setAttribute("role","img");strip.setAttribute("aria-label",groups.map(g=>`${g.name}: ${number(g.tokens)} tokens`).join("; "));
  strip.append(bar);stats.append(strip);
  const actions=element("div",undefined,"playground-open");const open=element("button","Open");
  open.type="button";open.dataset.corpus=item.id;open.addEventListener("click",()=>{opener=open;location.hash=format(initial(item.id));});
  const size=element("small",`Download: ${mb(item.package.bytes)}`);actions.append(open,size);
  void stored(item.id+":texts",item.package).then(exists=>{if(exists)size.textContent="In this browser";});
  article.append(info,stats,actions,details(item));return article;
}
function draw():void{
  const max=Math.max(...catalogue.map(item=>item.analysis.tokens));
  for(const [language,label] of [["en","English"],["pt","Portuguese"]] as const){
    const section=element("section",undefined,"playground-language"), heading=element("h2",label),
      cards=element("div",undefined,"playground-cards");
    for(const corpus of catalogue.filter(item=>item.language===language))cards.append(card(corpus,max));
    section.append(heading,cards);list.append(section);
  }
}
function close(restoreFocus=true) {
  frame?.remove();frame=null;current=null;localReady=false;localActive=false;localButtons(false);document.body.classList.remove("playground-opened");
  try {
    const theme=localStorage.getItem("theme");
    if(theme==="light"||theme==="dark"){
      document.documentElement.dataset.theme=theme;
      document.querySelector(".theme")?.setAttribute("aria-pressed",String(theme==="dark"));
    }
  } catch {}
  if(restoreFocus){opener?.focus();opener=null;}
}
function navigate() {
  if(!initialized)return;
  const route=parse(location.hash);
  if(route?.id==="local"&&localActive&&frame&&current){current=route;frame.contentWindow?.postMessage({kind:"route",route},location.origin);return;}
  const corpus=route&&catalogue.find(item=>item.id===route.id);
  if(!route||!corpus){close();return;}
  if(frame&&current?.id===route.id){current=route;frame.contentWindow?.postMessage({kind:"route",route},location.origin);return;}
  close(false);current=route;status.textContent="";
  frame=element("iframe");frame.id="playground-frame";frame.title=`CorpusWright Playground: ${corpus.name}`;
  frame.src=new URL("./runtime/playground-workbench.html",location.href).href;
  document.body.append(frame);document.body.classList.add("playground-opened");
  frame.focus();
}
window.addEventListener("hashchange",navigate);
window.addEventListener("message",event=>{
  if(event.origin!==location.origin||event.source!==frame?.contentWindow)return;
  if(localActive&&event.data.kind==="ready"){frame?.contentWindow?.postMessage({kind:"prepareLocal"},location.origin);return;}
  if(localActive&&event.data.kind==="prepared"){localReady=true;localButtons(true);localStatus.textContent="";return;}
  if(localActive&&event.data.kind==="localFailed"){const message=String(event.data.message);close();history.replaceState(null,"",location.pathname);localStatus.textContent=message;return;}
  if(!current)return;
  if(event.data.kind==="ready"){
    const chosen=catalogue.find(item=>item.id===current?.id);
    if(chosen)frame?.contentWindow?.postMessage({kind:"load",corpus:chosen,catalogue,route:current},location.origin);
  }
  if(event.data.kind==="close") {close();location.hash="";}
  if(event.data.kind==="open") location.hash=format(initial(event.data.id));
  if(event.data.kind==="route"){
    const next=event.data.route as Route;
    if(next.id===current.id&&format(next)!==format(current)){current=next;history.pushState(null,"",format(next));}
  }
  if(event.data.kind==="failed"){close();status.textContent="The corpus could not be downloaded. Try again";location.hash="";}
  if(event.data.kind==="opened"&&!localActive) {
    const opened=catalogue.find(c=>c.id===current!.id)!;
    void stored(opened.id+":texts",opened.package).then(exists=>{
    const button=document.querySelector<HTMLButtonElement>(`button[data-corpus="${opened.id}"]`);
    if(exists&&button?.nextElementSibling)button.nextElementSibling.textContent="In this browser";
    });
  }
});
window.addEventListener("pageshow",()=>{if(initialized)navigate();});
readCatalogue().then(items=>{catalogue=items;draw();initialized=true;status.textContent="";navigate();},()=>{status.textContent="The corpus could not be downloaded. Try again";});
