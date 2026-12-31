import { initResultExport } from "../features/result-export/panel";
import { SITE } from "../shared/site";
import type { CountedSpeakerLabel } from "../generated/CountedSpeakerLabel";
import { labelNames, labelNodes } from "../shared/speaker-labels";
import "./workbench.css";
import { FONT_OPTIONS, initAppearance } from "../app/appearance";
import { initThemeToggle, initAppChrome, closeAppMenu } from "../app/theme";
import { initViewNavigation, renderViewNavigation } from "../app/view-navigation";
import { dom } from "../app/dom";
import { createDefaultCleaningConfig } from "../app/cleaning-defaults";
import { initSettingsPanel } from "../features/settings/panel";
import { invoke, nameSubcorpora } from "./system-ipc";
import { CorpusScreen } from "../features/analyse/corpus/screen";
import { WordsScreen } from "../features/analyse/words/screen";
import { NgramsScreen, ngramsTab } from "../features/analyse/ngrams/screen";
import { SearchScreen, type Tab } from "../features/analyse/search/screen";
import { fileName,setTextAttributions,textAttribution } from "../features/analyse/corpus/format";
import { readTexts,type TextSize } from "../features/analyse/corpus/answers";
import { queryDocumentGroups, type CorpusOverview, type ConcordanceExpansionResult } from "../features/analyse/ipc";
import { TextChoice } from "../features/analyse/scope/choice";
import { ScopeControl } from "../features/analyse/scope/control";
import type { AnnotationScreenState } from "../features/analyse/annotation/control";
import type { KeynessLocation } from "../features/analyse/keyness/screen";
import { KeynessScreen, type KeynessTab } from "../features/analyse/keyness/workspace";
import type { Unit } from "../features/analyse/words/lists";
import type { Corpus, Credit } from "./catalogue";
import { mb, readCatalogue } from "./catalogue";
import { download } from "./storage";
import { initCover, leaveCover, sayOnCover, showCover } from "./cover";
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
let ngramsRun = 0;
let operation: AbortController | null = null;
let annotating: AbortController | null = null;
let lemmaDownload: AbortController | null = null;
let lemmas: "missing" | "loading" | "ready" | "failed" = "missing";
let allTexts: Promise<TextSize[]> | null = null;
let changingRoute = false;
let own = false;
let savedSearch = {query:"",tab:"lines"};
let savedWords = "types";
let savedKeyness: KeynessLocation | undefined;
let savedKeynessTab: KeynessTab = "words";
let savedNgrams = {query:"",tab:"sequences"};
let ready = false;
type CorpusGroup = "en" | "pt";
let available: Corpus[] = [];
let group: CorpusGroup | undefined;
let groupLoading: CorpusGroup | undefined;
let groupDownload: AbortController | null = null;
let groupMissing = false;
let menuKey = "";
const creditsByCorpus = new Map<string,Map<string,Credit>>();
const groupTitle = (value:CorpusGroup) => value==="en"?"All English corpora":"All Portuguese corpora";
const config = createDefaultCleaningConfig();
const choice = new TextChoice();
const state = () => ({overview:corpus,config,stale:false,building,progress:null,notice});
const build = () => ({config, corpusVersion:1, language, ask:<T>(question:()=>Promise<T>)=>question()});
function corpusFailureMessage(error: unknown): string {
  return String(error).replace(/^Error: /,"")==="Corpus counts differ from its catalogue."
    ? "The corpus was downloaded, but its counts differ from the catalogue. The catalogue needs updating."
    : "The corpus could not be downloaded. Try again";
}
function post(message: unknown) { window.parent.postMessage(message, location.origin); }
function locationChanged(next: Route, replace=false, silent=false) {
  route = {...next,group:next.view==="ngrams"?next.group:undefined,
    keyness:next.view==="keyness"?next.keyness:undefined};
  next=route;
  if(next.view!=="ngrams"&&(group||groupLoading)){void clearGroup();ngramsRun++;}
  updateScope();
  if(next.view==="search")savedSearch={query:next.query,tab:next.tab};
  if(next.view==="ngrams")savedNgrams={query:next.query,tab:next.tab};
  if(next.view==="words")savedWords=next.tab||"types";
  if(next.view==="keyness"){savedKeynessTab=next.tab==="parts"?"parts":"words";if(next.keyness)savedKeyness=next.keyness;}
  if (!changingRoute&&!silent) post({kind:"route",route:next,replace});
}
function openView(view: View) {
  locationChanged({...route,view,query:view==="search"?savedSearch.query:view==="ngrams"?savedNgrams.query:"",tab:view==="search"?savedSearch.tab:view==="words"?savedWords:view==="ngrams"?savedNgrams.tab:view==="keyness"?savedKeynessTab:"",keyness:view==="keyness"?savedKeyness:undefined});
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
  dialog.querySelector("article")!.replaceChildren(...labelNodes(await invoke<string>("readText",{path})));
  dialog.showModal();return true;
}
const corpusScreen=new CorpusScreen(dom.corpusView,{build:()=>post({kind:"close"}),search:searchFor,openText,chooseSubcorpus,compare:()=>openView("keyness")});
const wordsScreen=new WordsScreen(dom.wordsView,{
  build:()=>post({kind:"close"}),search:searchFor,annotate:()=>void loadAnnotation(),
  unitChanged(unit){
    locationChanged({...route,view:"words",query:"",tab:unit});
    if(unit==="lemmas"||unit==="partsOfSpeech") void loadAnnotation();
  }
});
const keynessScreen=new KeynessScreen(document.getElementById("keyness-view")!,{
  build:()=>post({kind:"close"}),search:searchFor,annotate:()=>void loadAnnotation(),
  location(tab,keyness,replace){
    if(route.view!=="keyness")return;
    locationChanged({...route,query:"",tab,keyness},replace);
    if(tab==="parts")void loadAnnotation();
  }
});
const searchScreen=new SearchScreen(dom.searchView,{
  build:()=>post({kind:"close"}),texts,chooseSubcorpus,chooseScope:scope=>choice.restore(scope),cancel:()=>void invoke("cancel_concordance_command"),
  location(query,tab){locationChanged({...route,view:"search",query,tab});}
});
const ngramsScreen=new NgramsScreen(dom.ngramsView,{
  build:()=>groupLoading?selectGroup(undefined):post({kind:"close"}),
  annotate:()=>group?void loadGroup(group,true):void loadLemmas(true),
  location(query,tab){locationChanged({...route,view:"ngrams",query,tab});},
  read(item){return invoke<ConcordanceExpansionResult>("readNgramContext",{corpusId:item.corpusId,
    query:{documentIndex:item.row.documentIndex,tokenIndex:item.row.tokenIndex,nodeTokenLength:item.row.nodeTokenLength,windowTokens:260}});},
  attribution(item){
    if(own)return undefined;
    const credit=creditsByCorpus.get(item.corpusId)?.get(item.row.sourcePath);
    return {title:credit?.title||item.title,project:item.corpusName||name,subcorpus:item.subcorpus,credit};
  }
});
function updateScope() {
  dom.scopeAnchor.hidden=choice.documentCount<2 || route.view==="keyness" ||
    (route.view==="ngrams"&&!!route.query.trim()&&!!group&&group!==language);
  if(dom.scopeAnchor.hidden) scopeControl.close();
}
function updateMenu() {
  if(own)return;
  const current=groupLoading??group;
  dom.appMenuProject.textContent=route.view==="ngrams"&&current?groupTitle(current):name;
  const key=[route.view==="ngrams",current,available.length,item?.id].join(":");
  if(menuKey===key)return;
  menuKey=key;
  const make=(label:string,action:()=>void,identity?:CorpusGroup)=>{
    const button=document.createElement("button");button.className="app-menu-item";button.type="button";
    button.textContent=label;button.addEventListener("click",action);
    if(identity){button.dataset.ngramGroup=identity;button.setAttribute("aria-pressed",String(current===identity));}
    return button;
  };
  const options=route.view==="ngrams"?(["en","pt"] as const).filter(lang=>available.some(c=>c.language===lang))
    .map(lang=>make(groupTitle(lang),()=>selectGroup(lang),lang)):[];
  dom.appMenu.replaceChildren(...options,...available.map(c=>make(c.name,()=>{
    if(c.id===item?.id&&route.view==="ngrams"&&(group||groupLoading))selectGroup(undefined);
    else post({kind:"open",id:c.id});
  })));
}
function primaryStatus() {
  dom.statusBar.textContent=item?`${name}: ${item.analysis.tokens.toLocaleString("en-GB")} tokens`:name;
}
async function clearGroup() {
  if(groupLoading)leaveCover();
  groupDownload?.abort();groupDownload=null;group=undefined;groupLoading=undefined;groupMissing=false;
  for(const id of creditsByCorpus.keys())if(id!==item?.id)creditsByCorpus.delete(id);
  primaryStatus();
  // Immediately queue the clear behind any already posted worker operation.
  await invoke("clearNgramPackages");
}
function selectGroup(target:CorpusGroup|undefined) {
  closeAppMenu(true);
  locationChanged({...route,group:target});
  if(target)void loadGroup(target);
  else {
    void clearGroup();ngramsRun++;ngramsScreen.setQuery(route.query,ngramsTab(route.tab));render();
  }
}
async function unpackLemmas(selected:Corpus,signal:AbortSignal,progress:(read:number,total:number)=>void):Promise<ArrayBuffer> {
  const asset=selected.analysis.lemmas;
  if(!asset)throw Error("The lemma list is unavailable.");
  const compressed=await download(selected.id+":lemmas",asset,signal,progress);
  const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  const bytes=await new Response(stream).arrayBuffer();
  if(bytes.byteLength!==asset.uncompressedBytes)throw Error("Lemma list size does not match.");
  return bytes;
}
async function loadGroup(target:CorpusGroup,retry=false) {
  if(!ready||own||!item||route.view!=="ngrams")return;
  if(!retry&&(group===target||groupLoading===target))return;
  const primary=item;
  groupDownload?.abort();const controller=new AbortController();groupDownload=controller;
  const signal=controller.signal;
  group=undefined;groupLoading=target;groupMissing=false;
  showCover(groupTitle(target));sayOnCover("Loading");
  if(lemmas==="loading"){lemmaDownload?.abort();lemmas="missing";}
  for(const id of creditsByCorpus.keys())if(id!==primary.id)creditsByCorpus.delete(id);
  const current=()=>!signal.aborted&&groupDownload===controller&&route.view==="ngrams"&&route.group===target;
  render();
  try {
    await invoke("clearNgramPackages");
    if(!current())return;
    let candidates=available.filter(c=>c.language===target);
    if(retry){
      try{const fresh=await readCatalogue();if(!current())return;
        candidates=candidates.map(c=>fresh.find(x=>x.id===c.id&&x.package.sha256===c.package.sha256)??c);}
      catch{/* Cached catalogue remains usable. */}
    }
    if(!candidates.length)throw Error("No corpus in this language.");
    const total=candidates.reduce((sum,c)=>sum+(c.id===primary.id?0:c.package.bytes)+(c.analysis.lemmas?.bytes??0),0);
    let completed=0;
    const progress=(read:number,size:number)=>{
      if(current())sayOnCover(read<size?`Downloading ${((completed+read)/1e6).toFixed(1)} of ${mb(total)}`:"Building the analysis",(completed+read)/total);
    };
    const fetchMap=async(c:Corpus)=>{
      let map:ArrayBuffer|null=null;
      try{map=await unpackLemmas(c,signal,progress);}catch{if(current())groupMissing=true;}
      completed+=c.analysis.lemmas?.bytes??0;return map;
    };
    for(const c of candidates){
      if(!current())return;
      if(c.id===primary.id){
        if(lemmas!=="ready"&&annot.kind!=="ready"){
          const map=await fetchMap(c);if(!current())return;
          if(map){await invoke("attachNgramLemmas",{bytes:map});lemmas="ready";}
          else lemmas="failed";
        }else completed+=c.analysis.lemmas?.bytes??0;
        continue;
      }
      const bytes=await download(c.id+":texts",c.package,signal,progress);
      completed+=c.package.bytes;
      const map=await fetchMap(c);if(!current())return;
      const credits=await invoke<Credit[]>("addNgramPackage",{bytes,sha256:c.package.sha256,
        lemmas:map??new ArrayBuffer(0),hasLemmas:map!==null,texts:c.analysis.texts,tokens:c.analysis.tokens});
      if(!current())return;
      creditsByCorpus.set(c.id,new Map(credits.map(credit=>[credit.file,credit])));
    }
    if(!current())return;
    await invoke("activateNgramGroup",{language:target});if(!current())return;
    group=target;groupLoading=undefined;ngramsRun++;leaveCover();
    dom.statusBar.textContent=`${groupTitle(target)}: ${candidates.reduce((sum,c)=>sum+c.analysis.tokens,0).toLocaleString("en-GB")} tokens`;
    ngramsScreen.setQuery(route.query,ngramsTab(route.tab));render();
  }catch(error){
    if(!current())return;
    await clearGroup();
    if(route.view!=="ngrams"||route.group!==target)return;
    locationChanged({...route,group:undefined});
    dom.statusBar.textContent=corpusFailureMessage(error);
    ngramsRun++;ngramsScreen.setQuery(route.query,ngramsTab(route.tab));render();
  }
}
function render() {
  updateMenu();updateScope();
  renderViewNavigation(ready ? route.view : null);
  for (const view of ["corpus","words","search","ngrams","keyness"] as const) {
    const element = document.getElementById(view+"-view")!;
    element.classList.toggle("hidden",view!==route.view);
    element.setAttribute("aria-hidden",String(view!==route.view));
  }
  const scope=choice.scope, subcorpora=choice.subcorpora;
  if(route.view==="corpus") corpusScreen.render({...state(),name,description:item?.description??null,subcorpus:scope.subcorpus,whole:scope.ids===null});
  if(route.view==="words") wordsScreen.render({...state(),run,build:build(),scope,subcorpora,annotation:annot,languages:[language]});
  if(route.view==="keyness") keynessScreen.render({...state(),run,build:build(),scope,subcorpora,annotation:annot,languages:[language]});
  else keynessScreen.suspend();
  if(route.view==="search") searchScreen.render({...state(),run,build:build(),scope,subcorpora,project:name});
  if(route.view==="ngrams") {
    ngramsScreen.render({...state(),building:building||!!groupLoading,run:ngramsRun,
      build:{...build(),language:group??language},scope,project:group?groupTitle(group):name,
      annotation:group?(groupMissing?"failed":"ready"):annot.kind==="ready"?"ready":lemmas,
      local:own,playground:!own,group:group?groupTitle(group):undefined,primary:name,
      dated:!group&&item?.analysis.datesComparable===true});
    if (ready && !groupLoading && !group && lemmas==="missing") void loadLemmas();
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
  if(own||!item||!corpus||annot.kind==="ready"||annot.kind==="download"||annot.kind==="packagedStale") return;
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
  } catch(error) {
    if(!signal.aborted){
      annot=String(error).replace(/^Error: /,"")==="Annotation does not match corpus: Stale"?{kind:"packagedStale"}:{kind:"downloadFailed"};
      render();
    }
  }
}
function applyRoute(next: Route) {
  if(format(route)===format(next)&&ready) return;
  changingRoute=true;route=next;
  try {
    if(next.view==="ngrams"&&next.group){void loadGroup(next.group);}
    else if(group||groupLoading){void clearGroup();ngramsRun++;}
    if(next.view==="ngrams") ngramsScreen.setQuery(next.query,ngramsTab(next.tab));
    if(next.view==="search") searchScreen.search(next.query,false,["lines","collocates","dispersion"].includes(next.tab)?next.tab as Tab:"lines");
    if(next.view==="words"){
      savedWords=next.tab||"types";
      wordsScreen.select(["types","lemmas","partsOfSpeech","stems"].includes(next.tab)?next.tab as Unit:"types");
    }
    if(next.view==="keyness"){
      savedKeynessTab=next.tab==="parts"?"parts":"words";savedKeyness=next.keyness;
      keynessScreen.restore(savedKeynessTab,next.keyness??null);
    }
    render();
    if((next.view==="words"&&(next.tab==="lemmas"||next.tab==="partsOfSpeech"))||(next.view==="keyness"&&next.tab==="parts")) void loadAnnotation();
  } finally {changingRoute=false;}
  if(format(route)!==format(next))post({kind:"route",route,replace:true});
}
async function load(selected: Corpus, catalogue: Corpus[], address:Route) {
  operation?.abort(); annotating?.abort(); operation=new AbortController(); const signal=operation.signal;
  lemmaDownload?.abort(); lemmas="missing";
  wordsScreen.reset();keynessScreen.reset();savedWords="types";savedKeyness=undefined;savedKeynessTab="words";
  own=false;item=selected;name=selected.name;language=selected.language;ready=false;route={...initial(item.id)};
  available=catalogue;menuKey="";creditsByCorpus.clear();
  building=true;render();
  showCover(name,item.description);sayOnCover("Loading");
  try {
    const bytes=await download(item.id+":texts",item.package,signal,(read,total)=>{
      if(read<total)sayOnCover(`Downloading ${(read/1e6).toFixed(1)} of ${mb(total)}`,read/total);
      post({kind:"progress",read,total});
    });
    sayOnCover("Building the analysis");
    const packageData=await invoke<{credits:Credit[]}>("loadPackage",{bytes,sha256:item.package.sha256,datesComparable:item.analysis.datesComparable===true});
    const credits=new Map(packageData.credits.map(credit=>[credit.file,credit]));
    setTextAttributions(credits);creditsByCorpus.set(item.id,credits);
    corpus=await invoke<CorpusOverview>("build_analysis_corpus_command",{request:{indices:null,corpusVersion:1,buildSignature:item.package.sha256,cleaningConfig:config}});
    if(corpus.documentCount!==item.analysis.texts||corpus.totalTokens!==item.analysis.tokens||corpus.totalTypes!==item.analysis.types) throw Error("Corpus counts differ from its catalogue.");
    await invoke("prepare_concordance_index",{corpusVersion:1,cleaningConfig:config});
    run++; ngramsRun++; building=false;ready=true;annot={kind:"missing"};allTexts=null;choice.reset();
    nameSubcorpora(new Map(item.analysis.subcorpora.map(group=>[group.folder??group.name,group.name])));
    choice.receive(await queryDocumentGroups(config),corpus.documentCount);
    dom.statusBar.textContent=`${name}: ${item.analysis.tokens.toLocaleString("en-GB")} tokens`;
    applyRoute(address);render();if(!groupLoading)leaveCover();post({kind:"opened",id:item.id});
  } catch(error) {
    if(!signal.aborted){building=false;notice=String(error);render();post({kind:"failed",message:corpusFailureMessage(error)});}
  }
}

const speakerBar=document.getElementById("speaker-bar")!;
const speakerButton=speakerBar.querySelector("button")!;
type FoundLabels={path:string;labels:CountedSpeakerLabel[]};
let speakers:FoundLabels[]=[];
let speakersCounted=true;
/** Says which speaker labels the texts of the person have, and offers to leave them out. */
function showSpeakers() {
  speakerBar.hidden=!own||!speakers.length;
  if(speakerBar.hidden)return;
  const counts=new Map<string,number>();
  for(const text of speakers)for(const {label,count} of text.labels)counts.set(label.name,(counts.get(label.name)??0)+count);
  const names=labelNames([...counts].sort((a,b)=>b[1]-a[1]).map(([label])=>label));
  speakerBar.querySelector("p")!.textContent=speakersCounted
    ?`Speaker labels found in ${speakers.length} of ${corpus!.documentCount} texts: ${names}.`:`Not counted: ${names}.`;
  speakerButton.textContent=speakersCounted?"Leave them out of every count":"Count them";
}
async function buildLocal() {
  corpus=await invoke<CorpusOverview>("build_analysis_corpus_command",{request:{indices:null,corpusVersion:1,
    buildSignature:speakersCounted?"local":"local, speaker labels not counted",cleaningConfig:config}});
  run++;ngramsRun++;allTexts=null;
  return corpus;
}
async function changeSpeakers() {
  speakerButton.disabled=true;
  try{
    await invoke("count_speaker_labels",{count:!speakersCounted});
    speakersCounted=!speakersCounted;
    building=true;render();
    const built=await buildLocal();
    choice.receive(await queryDocumentGroups(config),built.documentCount);
  }catch(error){notice=String(error);}
  finally{building=false;speakerButton.disabled=false;showSpeakers();render();}
}
speakerButton.addEventListener("click",()=>void changeSpeakers());

async function loadLocal(data:{language:"en"|"pt"|"fr";files:Array<{name:string;bytes:ArrayBuffer}>;rejected:string[];route:Route}){
  wordsScreen.reset();keynessScreen.reset();savedWords="types";savedKeyness=undefined;savedKeynessTab="words";
  own=true;item=null;name="Texts from this computer";language=data.language;route=initial("local");ready=false;building=true;
  document.documentElement.dataset.ownTexts="true";
  document.getElementById("playground-close")!.textContent="Texts from this computer";
  document.getElementById("playground-close")!.setAttribute("title","Close texts from this computer");
  dom.appMenuButton.parentElement!.hidden=true;
  setTextAttributions(new Map());annot={kind:"unavailable"};render();
  showCover(name);sayOnCover("Building the analysis");
  try{
    const result=await invoke<{accepted:number;rejected:string[]}>("loadFiles",{files:data.files,language});
    const rejected=[...data.rejected,...result.rejected];
    if(!result.accepted){post({kind:"localFailed",message:`Files left out: ${rejected.join(", ")}`});return;}
    speakers=await invoke<FoundLabels[]>("find_speaker_labels");speakersCounted=true;
    const built=await buildLocal();
    building=false;ready=true;choice.reset();showSpeakers();
    nameSubcorpora(new Map());
    choice.receive(await queryDocumentGroups(config),built.documentCount);
    dom.statusBar.textContent=rejected.length?`Files left out: ${rejected.join(", ")}`:`${built.documentCount} texts`;
    applyRoute(data.route);render();leaveCover();post({kind:"opened",id:"local"});
  }catch(error){post({kind:"localFailed",message:String(error)});}
}

initAppearance();initThemeToggle();initAppChrome();initViewNavigation(view=>{if(view!=="prepare")openView(view);});
initSettingsPanel({version:"0.1.0",about:false,sample:async()=>null});
initResultExport({
  source:()=>!ready?null:route.view==="corpus"?corpusScreen.exportSource():route.view==="words"?wordsScreen.exportSource():route.view==="search"?searchScreen.exportSource():route.view==="ngrams"?ngramsScreen.exportSource():route.view==="keyness"?keynessScreen.exportSource():null,
  context:()=>{
    if(!corpus||building||groupLoading)return null;
    if(group&&route.view==="ngrams"&&route.query.trim()){
      const members=available.filter(c=>c.language===group);
      return {name:groupTitle(group),overview:{...corpus,documentCount:members.reduce((n,c)=>n+c.analysis.texts,0),
        totalTokens:members.reduce((n,c)=>n+c.analysis.tokens,0)},config,
        members:members.map(c=>({name:c.name,version:c.version,checksum:c.package.sha256,licence:c.licence.name,citation:c.citation}))};
    }
    return {name,overview:corpus,config,...(item&&!own?{version:item.version,checksum:item.package.sha256,address:SITE+"playground/"+format(route),licence:item.licence.name,sourceCitation:item.citation}:{})};
  },
});
const scopeControl=new ScopeControl({anchor:dom.scopeAnchor,button:dom.scopeButton,menu:dom.scopeMenu},choice,texts,message=>{dom.statusBar.textContent=message;},()=>openView("keyness"));
choice.onChange(render);
function leave(){operation?.abort();annotating?.abort();lemmaDownload?.abort();groupDownload?.abort();post({kind:"close"});}
document.getElementById("playground-close")!.addEventListener("click",leave);
initCover(()=>groupLoading?selectGroup(undefined):leave());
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
