/** The website opens a second entry of the application only when a corpus is chosen. */
import { type Corpus, readCatalogue } from "./catalogue";
import { CorpusList } from "./corpus-list";
import { stored } from "./storage";
import { format, initial, parse, type Route } from "./route";

const status=document.getElementById("playground-status")!;
const list=new CorpusList(document.getElementById("playground-corpora")!,{
  open:id=>{opener=id;location.hash=format(initial(id));},
  kept:corpus=>stored(corpus.id+":texts",corpus.package),
});
// The same mark of the contents as this script, so that both are of one version.
const workbenchAddress=new URL("./runtime/playground-workbench.html"+new URL(import.meta.url).search,location.href).href;
let catalogue: Corpus[]=[];
let frame: HTMLIFrameElement | null=null;
let current: Route | null=null;
/** The corpus whose button takes the focus back when the corpus is closed. */
let opener: string | null=null;
let initialized=false;
let localReady=false, localActive=false;
let localRoute=initial("local");
let localLanguage="";
const languageButtons=[...document.querySelectorAll<HTMLButtonElement>("[data-own-language]")];
const localStatus=document.getElementById("own-status")!;
const fileButton=document.getElementById("own-files-button") as HTMLButtonElement;
const folderButton=document.getElementById("own-folder-button") as HTMLButtonElement;
const filesInput=document.getElementById("own-files") as HTMLInputElement;
const folderInput=document.getElementById("own-folder") as HTMLInputElement;
const drop=document.getElementById("own-drop")!;
function localButtons(enabled:boolean){fileButton.disabled=folderButton.disabled=!enabled;}
function prepareLocal(){
  if(frame)close(false);
  localActive=true;localReady=false;localButtons(false);
  localRoute=initial("local");
  localStatus.textContent="Loading";
  frame=element("iframe");frame.id="playground-frame";frame.className="is-own is-preparing";frame.title="Texts from this computer";
  frame.src=workbenchAddress;
  document.body.append(frame);
}
function chooseLanguage(language:string){
  localLanguage=language;
  for(const button of languageButtons)button.setAttribute("aria-pressed",String(button.dataset.ownLanguage===language));
}
for(const button of languageButtons)button.addEventListener("click",()=>{prepareLocal();chooseLanguage(button.dataset.ownLanguage!);});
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
  frame.contentWindow?.postMessage({kind:"loadLocal",language:localLanguage,files:packed,rejected,route:localRoute},location.origin,packed.map(f=>f.bytes));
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
function close(restoreFocus=true) {
  frame?.remove();frame=null;current=null;localReady=false;localActive=false;localButtons(false);chooseLanguage("");document.body.classList.remove("playground-opened");
  try {
    const theme=localStorage.getItem("theme");
    if(theme==="light"||theme==="dark"){
      document.documentElement.dataset.theme=theme;
      document.querySelector(".theme")?.setAttribute("aria-pressed",String(theme==="dark"));
    }
  } catch {}
  if(restoreFocus&&opener){list.focus(opener);opener=null;}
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
  frame.src=workbenchAddress;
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
    if(next.id===current.id&&format(next)!==format(current)){current=next;if(event.data.replace===true)history.replaceState(null,"",format(next));else history.pushState(null,"",format(next));}
  }
  if(event.data.kind==="failed"){close();status.textContent="The corpus could not be downloaded. Try again";location.hash="";}
});
window.addEventListener("pageshow",()=>{if(initialized)navigate();});
readCatalogue().then(items=>{catalogue=items;list.show(items);initialized=true;status.textContent="";navigate();},()=>{status.textContent="The corpus could not be downloaded. Try again";});

/** The two tabs of the page: the built-in corpora, and the texts of the visitor. */
const tabs=[...document.querySelectorAll<HTMLButtonElement>(".playground-tabs [role=tab]")];
function selectTab(chosen:HTMLButtonElement){
  for(const tab of tabs){
    const selected=tab===chosen;
    tab.setAttribute("aria-selected",String(selected));
    tab.tabIndex=selected?0:-1;
    document.getElementById(tab.getAttribute("aria-controls")!)!.hidden=!selected;
  }
}
tabs.forEach((tab,index)=>{
  tab.addEventListener("click",()=>selectTab(tab));
  tab.addEventListener("keydown",event=>{
    if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight")return;
    event.preventDefault();
    const next=tabs[(index+(event.key==="ArrowRight"?1:tabs.length-1))%tabs.length];
    selectTab(next);next.focus();
  });
});
