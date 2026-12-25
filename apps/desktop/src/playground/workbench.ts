import "./workbench.css";
import { FONT_OPTIONS, initAppearance } from "../app/appearance";
import { initThemeToggle, initAppChrome } from "../app/theme";
import { initViewNavigation, renderViewNavigation } from "../app/view-navigation";
import { dom } from "../app/dom";
import { createDefaultCleaningConfig } from "../app/cleaning-defaults";
import { initSettingsPanel } from "../features/settings/panel";
import { invoke } from "./system-ipc";
import { CorpusScreen } from "../features/analyse/corpus/screen";
import { WordsScreen } from "../features/analyse/words/screen";
import { NgramsScreen, ngramsTab } from "../features/analyse/ngrams/screen";
import { SearchScreen, type Tab } from "../features/analyse/search/screen";
import { fileName,setTextAttributions,textAttribution } from "../features/analyse/corpus/format";
import { readTexts,type TextSize } from "../features/analyse/corpus/answers";
import { queryDocumentGroups, type CorpusOverview } from "../features/analyse/ipc";
import { TextChoice } from "../features/analyse/scope/choice";
import { ScopeControl } from "../features/analyse/scope/control";
import type { AnnotationScreenState } from "../features/analyse/annotation/control";
import type { Unit } from "../features/analyse/words/lists";
import type { Corpus, Credit } from "./catalogue";
import { mb, readCatalogue } from "./catalogue";
import { download } from "./storage";
import { type Route, type View, initial, format } from "./route";

let item: Corpus | null = null;
let route: Route = initial("local");
let corpus: CorpusOverview | null = null;
let name = "";
let language: "en"|"pt"|"fr" = "en";
let building = false;
let notice: string | null = null;
let annot: AnnotationScreenState = {kind:"unavailable"};
let run = 0;
let operation: AbortController | null = null;
let annotating: AbortController | null = null;
let lemmaDownload: AbortController | null = null;
let lemmas: "missing" | "loading" | "ready" | "failed" = "missing";
let allTexts: Promise<TextSize[]> | null = null;
let changingRoute = false;
let own = false;
let savedSearch = {query:"",tab:"lines"};
let savedWords = "types";
let savedNgrams = {query:"",tab:"sequences"};
let ready = false;
const config = createDefaultCleaningConfig();
const choice = new TextChoice();
const state = () => ({overview:corpus,config,stale:false,building,progress:null,notice});
const build = () => ({config, corpusVersion:1, language, ask:<T>(question:()=>Promise<T>)=>question()});
function post(message: unknown) { window.parent.postMessage(message, location.origin); }
function locationChanged(next: Route) {
  route = next;
  if(next.view==="search")savedSearch={query:next.query,tab:next.tab};
  if(next.view==="ngrams")savedNgrams={query:next.query,tab:next.tab};
  if(next.view==="words")savedWords=next.tab||"types";
  if (!changingRoute) post({kind:"route",route:next});
}
function openView(view: View) {
  locationChanged({...route,view,query:view==="search"?savedSearch.query:view==="ngrams"?savedNgrams.query:"",tab:view==="search"?savedSearch.tab:view==="words"?savedWords:view==="ngrams"?savedNgrams.tab:""});
  render();
}
function searchFor(query:string, caseSensitive=false) {
  locationChanged({...route,view:"search",query,tab:"lines"});
  searchScreen.search(query,caseSensitive);
  render();
  searchScreen.focusQuery();
}
function chooseSubcorpus(index:number) {
  if (choice.scope.subcorpus === index) choice.chooseWhole();
  else choice.chooseSubcorpus(index);
}
function texts() {
  if(!corpus) return Promise.resolve([]);
  return allTexts ??= readTexts(corpus.documentCount,config);
}
const dialog=document.querySelector<HTMLDialogElement>("#playground-text")!;
dialog.querySelector("button")!.addEventListener("click",()=>dialog.close());
async function openText(path:string):Promise<boolean> {
  const credit=textAttribution(path);
  dialog.querySelector("h2")!.textContent=fileName(path);
  const p=dialog.querySelector("#playground-text-credit")!;
  p.textContent=credit?.credit??"";
  if(credit?.link?.startsWith("https://")||credit?.link?.startsWith("http://")){
    const a=document.createElement("a");a.href=credit.link;a.target="_blank";a.rel="noopener noreferrer";a.textContent="Source";p.append(" ",a);
  }
  dialog.querySelector("article")!.textContent=await invoke<string>("readText",{path});
  dialog.showModal();return true;
}
const corpusScreen=new CorpusScreen(dom.corpusView,{build:()=>post({kind:"close"}),search:searchFor,openText,chooseSubcorpus});
const wordsScreen=new WordsScreen(dom.wordsView,{
  build:()=>post({kind:"close"}),search:searchFor,annotate:()=>void loadAnnotation(),
  unitChanged(unit){
    locationChanged({...route,view:"words",query:"",tab:unit});
    if(unit==="lemmas"||unit==="partsOfSpeech") void loadAnnotation();
  }
});
const searchScreen=new SearchScreen(dom.searchView,{
  build:()=>post({kind:"close"}),texts,chooseSubcorpus,chooseScope:scope=>choice.restore(scope),cancel:()=>void invoke("cancel_concordance_command"),
  location(query,tab){locationChanged({...route,view:"search",query,tab});}
});
const ngramsScreen=new NgramsScreen(dom.ngramsView,{
  build:()=>post({kind:"close"}), annotate:()=>void loadLemmas(true),
  location(query,tab){locationChanged({...route,view:"ngrams",query,tab});}
});
function render() {
  renderViewNavigation(ready ? route.view : null);
  for (const view of ["corpus","words","search","ngrams"] as const) {
    const element = document.getElementById(view+"-view")!;
    element.classList.toggle("hidden",view!==route.view);
    element.setAttribute("aria-hidden",String(view!==route.view));
  }
  const scope=choice.scope, subcorpora=choice.subcorpora;
  if(route.view==="corpus") corpusScreen.render({...state(),name,description:item?.description??null,subcorpus:scope.subcorpus,whole:scope.ids===null});
  if(route.view==="words") wordsScreen.render({...state(),run,build:build(),scope,subcorpora,annotation:annot,languages:[language]});
  if(route.view==="search") searchScreen.render({...state(),run,build:build(),scope,subcorpora,project:name});
  if(route.view==="ngrams") {
    ngramsScreen.render({...state(),run,build:build(),scope,project:name,
      annotation:annot.kind==="ready"?"ready":lemmas,local:own,playground:!own,
      dated:item?.analysis.datesComparable===true});
    if (ready && lemmas==="missing") void loadLemmas();
  }
}
async function loadLemmas(retry=false) {
  if(own||!item||!ready||lemmas==="ready"||lemmas==="loading") return;
  const selected=item;
  lemmaDownload?.abort(); lemmaDownload=new AbortController();
  const signal=lemmaDownload.signal;
  lemmas="loading";render();
  try {
    let asset=selected.analysis.lemmas;
    if(!asset && retry) {
      const updated=(await readCatalogue()).find(c=>c.id===selected.id&&c.package.sha256===selected.package.sha256);
      asset=updated?.analysis.lemmas;
    }
    if(!asset) throw Error("The lemma list is unavailable.");
    const compressed=await download(selected.id+":lemmas",asset,signal,()=>{});
    const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
    const bytes=await new Response(stream).arrayBuffer();
    if(bytes.byteLength!==asset.uncompressedBytes) throw Error("Lemma list size does not match.");
    if(signal.aborted||selected!==item) return;
    await invoke("attachNgramLemmas",{bytes});
    if(signal.aborted||selected!==item) return;
    lemmas="ready";render();
  } catch { if(!signal.aborted&&selected===item){lemmas="failed";render();} }
}
async function loadAnnotation() {
  if(own||!item||!corpus||annot.kind==="ready"||annot.kind==="download") return;
  annotating?.abort(); annotating=new AbortController(); const signal=annotating.signal;
  const asset=item.analysis.annotation;
  annot={kind:"download",read:0,total:asset.bytes};render();
  try {
    const compressed=await download(item.id+":annotation",asset,signal,(read,total)=>{
      annot={kind:"download",read,total};render();
    });
    const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
    const raw=await new Response(stream).arrayBuffer();
    if(raw.byteLength!==asset.uncompressedBytes) throw Error("Annotation size does not match.");
    corpus=await invoke<CorpusOverview>("attachAnnotation",{bytes:raw});
    annot={kind:"ready"};render();
  } catch { if(!signal.aborted){annot={kind:"downloadFailed"};render();} }
}
function applyRoute(next: Route) {
  if(format(route)===format(next)&&ready) return;
  changingRoute=true;route=next;
  try {
    if(next.view==="ngrams") ngramsScreen.setQuery(next.query,ngramsTab(next.tab));
    if(next.view==="search") searchScreen.search(next.query,false,["lines","collocates","dispersion"].includes(next.tab)?next.tab as Tab:"lines");
    if(next.view==="words"&&["types","lemmas","partsOfSpeech","stems"].includes(next.tab)) wordsScreen.select(next.tab as Unit);
    render();
    if(next.view==="words"&&(next.tab==="lemmas"||next.tab==="partsOfSpeech")) void loadAnnotation();
  } finally {changingRoute=false;}
}
async function load(selected: Corpus, catalogue: Corpus[], address:Route) {
  operation?.abort(); operation=new AbortController(); const signal=operation.signal;
  lemmaDownload?.abort(); lemmas="missing";
  own=false;item=selected;name=selected.name;language=selected.language;ready=false;route={...initial(item.id)};
  dom.appMenuProject.textContent=name;
  dom.appMenu.replaceChildren(...catalogue.map(c=>{
    const button=document.createElement("button");button.className="app-menu-item";button.type="button";button.textContent=c.name;button.addEventListener("click",()=>post({kind:"open",id:c.id}));return button;
  }));
  building=true;render();
  try {
    const bytes=await download(item.id+":texts",item.package,signal,(read,total)=>{
      dom.statusBar.textContent=`Download: ${mb(read)} of ${mb(total)}`;post({kind:"progress",read,total});
    });
    const packageData=await invoke<{credits:Credit[]}>("loadPackage",{bytes,sha256:item.package.sha256,datesComparable:item.analysis.datesComparable===true});
    setTextAttributions(new Map(packageData.credits.map(credit=>[credit.file,credit])));
    corpus=await invoke<CorpusOverview>("build_analysis_corpus_command",{request:{indices:null,corpusVersion:1,buildSignature:item.package.sha256,cleaningConfig:config}});
    if(corpus.documentCount!==item.analysis.texts||corpus.totalTokens!==item.analysis.tokens||corpus.totalTypes!==item.analysis.types) throw Error("Corpus counts differ from its catalogue.");
    await invoke("prepare_concordance_index",{corpusVersion:1,cleaningConfig:config});
    run++; building=false;ready=true;annot={kind:"missing"};allTexts=null;choice.reset();
    const groups=await queryDocumentGroups(config);
    choice.receive(groups.map(group=>({...group,name:item!.analysis.subcorpora.find(g=>g.folder===group.name)?.name??group.name})),corpus.documentCount);
    dom.statusBar.textContent=`${name}: ${item.analysis.tokens.toLocaleString("en-GB")} tokens`;
    applyRoute(address);render();document.getElementById("playground-close")!.focus();post({kind:"opened",id:item.id});
  } catch(error) {
    if(!signal.aborted){building=false;notice=String(error);render();post({kind:"failed",message:"The corpus could not be downloaded. Try again"});}
  }
}

async function loadLocal(data:{language:"en"|"pt"|"fr";files:Array<{name:string;bytes:ArrayBuffer}>;rejected:string[];route:Route}){
  own=true;item=null;name="Texts from this computer";language=data.language;route=initial("local");ready=false;building=true;
  document.documentElement.dataset.ownTexts="true";
  document.getElementById("playground-close")!.textContent="Texts from this computer";
  document.getElementById("playground-close")!.setAttribute("title","Close texts from this computer");
  dom.appMenuButton.parentElement!.hidden=true;
  setTextAttributions(new Map());annot={kind:"unavailable"};render();
  try{
    const result=await invoke<{accepted:number;rejected:string[]}>("loadFiles",{files:data.files,language});
    const rejected=[...data.rejected,...result.rejected];
    if(!result.accepted){post({kind:"localFailed",message:`Files left out: ${rejected.join(", ")}`});return;}
    corpus=await invoke<CorpusOverview>("build_analysis_corpus_command",{request:{indices:null,corpusVersion:1,buildSignature:"local",cleaningConfig:config}});
    building=false;ready=true;run++;allTexts=null;choice.reset();
    choice.receive(await queryDocumentGroups(config),corpus.documentCount);
    dom.statusBar.textContent=rejected.length?`Files left out: ${rejected.join(", ")}`:`${corpus.documentCount} texts`;
    applyRoute(data.route);render();post({kind:"opened",id:"local"});
  }catch(error){post({kind:"localFailed",message:String(error)});}
}

initAppearance();initThemeToggle();initAppChrome();initViewNavigation(view=>{if(view!=="prepare")openView(view);});
initSettingsPanel({version:"0.1.0",about:false,sample:async()=>null});
new ScopeControl({anchor:dom.scopeAnchor,button:dom.scopeButton,menu:dom.scopeMenu},choice,texts,message=>{dom.statusBar.textContent=message;});
choice.onChange(render);
document.getElementById("playground-close")!.addEventListener("click",()=>{operation?.abort();annotating?.abort();lemmaDownload?.abort();post({kind:"close"});});
document.addEventListener("keydown",event=>{if(!event.defaultPrevented){if(route.view==="search")searchScreen.key(event);else if(route.view==="ngrams"&&ngramsScreen.key(event))event.preventDefault();}});
window.addEventListener("message",event=>{
  if(event.origin!==location.origin||event.source!==window.parent) return;
  if(event.data.kind==="prepareLocal") void (async()=>{
    await invoke("prepareLocal");
    // Load static font resources before the file picker is enabled.
    if(document.fonts) await Promise.all(FONT_OPTIONS.filter(f=>f.id!=="system-ui").map(f=>document.fonts.load(`400 20px "${f.family}"`).catch(()=>[])));
    post({kind:"prepared"});
  })();
  if(event.data.kind==="loadLocal") void loadLocal(event.data);
  if(event.data.kind==="load") void load(event.data.corpus,event.data.catalogue,event.data.route);
  if(event.data.kind==="route") applyRoute(event.data.route);
});
post({kind:"ready"});
