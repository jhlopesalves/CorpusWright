import { TYPE_CLASSES } from "../words/names";
import { keynessExport } from "../../result-export/keyness";
import { SITE } from "../../../shared/site";
/** The comparison, its four views and the word shared by them. */
import { labelNodes } from "../../../shared/speaker-labels";
import katex from "katex";
import "katex/dist/katex.min.css";
import type { KeynessRow } from "../../../generated/KeynessRow";
import type { AnalysisDocumentSelection, ConcordanceRow, FrequencyTokenClass, KeynessChanceResult, KeynessQuery, KeynessResult, KeynessWordResult } from "../ipc";
import { cancelKeyness, queryKeyness, queryKeynessChance, queryKeynessPreviews, queryKeynessWord, searchConcordance } from "../ipc";
import { button, html, svg } from "../corpus/markup";
import { PointExplorer, stepAlong } from "../corpus/points";
import { dpPair, whole } from "../corpus/format";
import { figureFile, saveFigure } from "../corpus/save-figure";
import { picker, segments, tick } from "../fields";
import { dotAt, drawDispersion } from "../search/dispersion-figure";
import type { Scope, Subcorpus } from "../scope/choice";
import type { Comparison } from "./parts-page";
import type { Build, ListSettings } from "../words/lists";
import { absent, bindPlot, CAPTIONS, estimatePlot, highlight, histogram, interval, optionalRate, proportional, rate, rateLabel, RATE_CHOICES, ratio, side, skyline, skylineCounts, textRows, textScale, textsPlot, times, wordsPlot, type KeyPlot, type KeynessView, type RateChoice, type RatioKind } from "./figures";

const VIEWS: ReadonlyArray<readonly [KeynessView,string]> = [["estimates","Estimates"],["texts","Texts"],["table","Table"],["words","Words"]];
const METHODS: Record<KeynessView, string> = {
  estimates:"Occurrences are modelled with a negative binomial distribution, which allows variation between texts; the rate divides occurrences by tokens. Evidence compares the fit of one rate for both groups with separate rates. Two statistical comparisons give p-values, each the probability of a result at least as extreme if the rates were equal. The larger p-value is adjusted for the number of words compared. A mark requires an adjusted p-value below 0.01, occurrences in both groups and no opposition between the group favoured by the model and the group with the higher observed rate. Words with few occurrences are seldom marked, even when the difference is large. The 95% ratio interval measures variation when one text is excluded at a time. The grey bands show the 95th and 99th percentiles of absolute log ratios from 300 random reallocations of texts, grouped by frequency and smoothed so the bands do not widen. They do not determine marks. A shrunken ratio is drawn towards 1 according to its uncertainty.",
  texts:"Each point represents the share of texts containing the word in each group. The small figures show its occurrences by text.",
  table:CAPTIONS.table+" Marks use both statistical comparisons described under Estimates. Words with fewer than 20 occurrences or occurring in fewer than five texts are excluded.",
  words:CAPTIONS.words+" Marks use both statistical comparisons described under Estimates. A word absent from one group has neither a ratio nor an interval.",
};
interface Group { id: string; name: string; ids: number[]; tokens: number; path?: string | null }
export interface KeynessLocation { a: string; b: string; view: KeynessView; word: string | null; include?: FrequencyTokenClass; hideStopwords?: boolean; ratioKind?: RatioKind; rate?: RateChoice; /** The part of speech chosen in the second tab. */ part?: string }
interface ChoiceState { scope: Scope; subcorpora: readonly Subcorpus[]; total: number; tokens: number; list: ListSettings }
const selected = (ids: number[]): AnalysisDocumentSelection => ({allDocuments:false,ids,excludedIds:[]});
const FORMULAS: Record<KeynessView, readonly string[]> = {
  estimates:[String.raw`k_d\sim \mathrm{NB}(rt_d,\alpha),\quad \mathrm{Var}(k_d)=rt_d+\alpha(rt_d)^2`,String.raw`2(\ln L_1-\ln L_0),\quad R e^{\pm t_{.975,\nu}s}`,String.raw`s^2=v_A+v_B,\quad v=\frac{n-1}{n}\sum_i\left(\ell_{(-i)}-\bar\ell\right)^2`],
  texts:[String.raw`\frac{\#\{d:k_d>0\}}{n},\quad k_d`],
  table:[String.raw`2(\ln L_1-\ln L_0),\quad R=\frac{r_A}{r_B},\quad DP=\frac{1}{2}\sum_d\left|\frac{k_d}{K}-\frac{t_d}{\sum t_d}\right|`],
  words:[String.raw`R=\frac{r_A}{r_B},\quad r=\frac{k}{t}`],
};
const NO_GROUPS = "Keyness compares two groups of texts. This corpus has no subcorpora. They come from the first folder below the path shared by all texts. Texts selected in Words or Search can also be compared with the others.";
const OTHER = "rest";
const OWN = "selected";
const titleCase=(text:string)=>text.charAt(0).toUpperCase()+text.slice(1);
const sameIds=(a: readonly number[],b: readonly number[])=>a.length===b.length&&a.every((id,i)=>id===b[i]);
export const overlap=(a:readonly number[],b:readonly number[]):boolean=>{const ids=new Set(a);return b.some(id=>ids.has(id));};
type Sort = "evidence" | "ratio" | "shrunk" | "ca" | "cb" | "ra" | "rb" | "ta" | "tb";
const PAGE=40;
// Mirrors the core marking limits solely to choose the initial question.
const canMark=(a:number,b:number):boolean=>Math.min(a,b)>=20&&Math.max(a,b)<=160&&Math.max(a,b)<=4*Math.min(a,b);

export class KeynessPage {
  readonly question = html("div",{class:"keyness key-question"});
  readonly element = html("div",{class:"keyness keyness-content"});
  readonly #build:Build;
  readonly #search:(word:string,caseSensitive:boolean)=>void;
  readonly #location?:(location:KeynessLocation,replace?:boolean)=>void;
  readonly #answered?:()=>void;
  readonly #a=html("select",{class:"a","aria-label":"Group"});
  readonly #b=html("select",{class:"b","aria-label":"Compared with"});
  readonly #versus=html("div",{class:"key-versus"});
  readonly #legend=html("div",{class:"key-legend",role:"status"});
  readonly #stage=html("div",{class:"key-stage"});
  readonly #detail=html("section",{class:"key-detail"});
  readonly #caption=html("p",{class:"key-caption"});
  readonly #plotHost=html("div",{class:"key-plot-host"});
  readonly #sideHost=html("div",{class:"key-side-host"});
  readonly #method=html("div",{class:"key-method",hidden:true});
  readonly #methodButton:HTMLButtonElement;
  readonly #ratioField;
  readonly #rateField;
  readonly #views;
  readonly #save:HTMLButtonElement;
  readonly #tools;
  readonly #resize:ResizeObserver;
  #groups:Group[]=[];
  #scope:Scope|null=null;
  #aId="";
  #bId=OTHER;
  #total=0;
  #tokens=0;
  #include:FrequencyTokenClass="alphabetic";
  #hide=false;
  #view:KeynessView="estimates";
  #kind:RatioKind="observed";
  #rate:RateChoice="none";
  #comparison:KeynessQuery|null=null;
  #result:KeynessResult|null=null;
  #chance:KeynessChanceResult|null=null;
  #chanceMessage="";
  #chosen:string|null=null;
  #word:KeynessWordResult|null=null;
  #lines:ConcordanceRow[]=[];
  #details=new Map<string,KeynessWordResult>();
  #mini=new Map<string,{a:number[];b:number[];aTexts:number;bTexts:number}>();
  #revision=0;#wordRevision=0;#listRevision=0;
  #queryKey="";
  #comparisonState:"idle"|"pending"|"done"|"failed"="idle";
  #active=false;
  #plot:KeyPlot|null=null;
  #page=0;#order:Sort="evidence";#ascending=false;#listSide:"a"|"b"="a";
  #listOrder:"evidence"|"ratio"|"frequency"="evidence";
  #allWords=false;
  #pending:KeynessLocation|null|undefined=undefined;
  #renderFrame=0;
  readonly #announcer=html("p",{class:"corpus-announcer",role:"status"});
  #width=0;
  #message="";
  constructor(build:Build,search:(word:string,caseSensitive:boolean)=>void,location?:(location:KeynessLocation,replace?:boolean)=>void,answered?:()=>void){
    this.#build=build;this.#search=search;this.#location=location;this.#answered=answered;
    this.#a.addEventListener("change",()=>{this.#aId=this.#a.value;if(!this.#allowedB().some(g=>g.id===this.#bId))this.#bId=OTHER;this.#ask();});
    this.#b.addEventListener("change",()=>{this.#bId=this.#b.value;this.#ask();});
    this.#versus.append(this.#a,html("span",{},"against"),this.#b);
    this.question.append(this.#versus,this.#legend);
    this.#methodButton=button("key-link","Method",()=>{this.#method.hidden=!this.#method.hidden;this.#methodButton.setAttribute("aria-expanded",String(!this.#method.hidden));},{"aria-expanded":"false"});
    this.#views=segments("View",VIEWS,this.#view,view=>{this.#view=view;this.#page=0;this.#announce();this.#render();});
    this.#ratioField=picker("Ratio",[["observed","observed"],["shrunken","shrunken"]] as const,this.#kind,kind=>{this.#kind=kind;this.#announce();this.#render();});
    this.#rateField=picker("Rate",RATE_CHOICES,this.#rate,choice=>{this.#rate=choice;if(choice==="none"&&(this.#order==="ra"||this.#order==="rb"))this.#order="evidence";this.#announce();this.#render();});
    this.#save=button("key-link","Save SVG",()=>{
      const plot=this.#plot, title=`${this.#name(this.#aId)} against ${this.#name(this.#bId)}${this.#view==="estimates"?(this.#kind==="observed"?": observed ratios":": shrunken ratios"):""}`,caption=this.#caption.textContent??"";
      if(plot)void saveFigure("Key words: "+this.#view,()=>{
        // A file has all the names and no chosen word.
        highlight(plot,null);
        try{return figureFile(this.element,plot.drawing,{title,caption},1);}finally{highlight(plot,this.#chosen);}
      }).catch(error=>{this.#message=String(error);this.#render();});
    });
    this.#tools=html("div",{class:"key-tools"},this.#views.element,html("div",{class:"key-options"},this.#ratioField.element,this.#rateField.element,this.#methodButton,this.#save));
    this.element.append(this.#tools,this.#method,this.#stage,this.#caption,this.#detail,this.#announcer);
    this.#resize=new ResizeObserver(()=>{const width=this.element.clientWidth;if(this.#active&&width>0&&width!==this.#width){this.#width=width;cancelAnimationFrame(this.#renderFrame);this.#renderFrame=requestAnimationFrame(()=>this.#render());}});
    this.#resize.observe(this.element);
  }
  open(state:ChoiceState):void{
    this.#active=true;this.#total=state.total;this.#tokens=state.tokens;
    const groups:Group[]=state.subcorpora.map((g,i)=>({id:`g${i}`,name:g.name,ids:[...g.ids],tokens:g.tokens,path:g.path}));
    if(state.scope.ids!==null&&state.scope.subcorpus===null)groups.unshift({id:OWN,name:"Selected texts",ids:[...state.scope.ids],tokens:0});
    const changed=groups.length!==this.#groups.length||groups.some((g,i)=>!this.#groups[i]||g.name!==this.#groups[i].name||!sameIds(g.ids,this.#groups[i].ids));
    this.#groups=groups;
    if(this.#scope!==state.scope||changed||!groups.some(g=>g.id===this.#aId)){
      const preferred=state.scope.subcorpus!==null?`g${state.scope.subcorpus}`:state.scope.ids!==null?OWN:groups.filter(g=>g.id!==OWN).reduce<Group|null>((best,g)=>!best||g.tokens>best.tokens?g:best,null)?.id;
      this.#aId=preferred??groups[0]?.id??"";this.#bId=OTHER;
      if(state.scope.ids===null)this.#defaultPair();
    }
    this.#scope=state.scope;this.#include=state.list.include;this.#hide=state.list.hideStopwords;
    const restoring=this.#pending!==undefined;
    if(restoring){
      const p=this.#pending;this.#pending=undefined;
      const a=p&&groups.find(g=>g.name===p.a), b=p&&groups.find(g=>g.name===p.b);
      if(p&&a&&(p.b===OTHER||(b&&!overlap(a.ids,b.ids)))){
        this.#aId=a.id;this.#bId=p.b===OTHER?OTHER:b!.id;this.#view=p.view;this.#kind=p.ratioKind??"observed";this.#rate=p.rate??"none";
        if(this.#chosen!==p.word){this.#chosen=p.word;this.#word=null;this.#lines=[];this.#wordRevision++;}
      }else{
        this.#aId=groups.filter(g=>g.id!==OWN).reduce<Group|null>((best,g)=>!best||g.tokens>best.tokens?g:best,null)?.id??groups[0]?.id??"";
        this.#bId=OTHER;if(state.scope.ids===null)this.#defaultPair();this.#view="estimates";this.#kind="observed";this.#rate="none";this.#chosen=null;this.#word=null;this.#lines=[];this.#wordRevision++;
      }
    }
    if(this.#rate==="none"&&(this.#order==="ra"||this.#order==="rb"))this.#order="evidence";
    this.#ask(restoring);
  }
  suspend():void{if(this.#active){this.#active=false;this.#listRevision++;}}
  close():void{this.#active=false;this.#revision++;this.#wordRevision++;this.#listRevision++;this.#resize.disconnect();cancelAnimationFrame(this.#renderFrame);void cancelKeyness().catch(()=>{});}
  restore(location:KeynessLocation|null):void{this.#pending=location;}
  /** The two groups compared, or null without a question that can be asked. */
  comparison():Comparison|null{
    const a=this.#groups.find(g=>g.id===this.#aId),b=this.#groups.find(g=>g.id===this.#bId);
    if(!a||a.ids.length<2||(b?b.ids.length:this.#total-a.ids.length)<2)return null;
    return {query:{a:selected(a.ids),b:b?selected(b.ids):null},names:[this.#name(this.#aId),this.#name(this.#bId)],customA:this.#aId===OWN};
  }
  exportSource(){
    const result=this.#result;
    if(!result||!this.#rows().length||!this.#comparison)return null;
    let rows=this.#rows();
    if(this.#view==="table")rows=this.#sorted(rows);
    else if(this.#view==="texts"){
      const direction=this.#listSide, order=this.#listOrder;
      rows=[...rows].sort((a,b)=>Number(side(b)===direction)-Number(side(a)===direction)||
        (order==="ratio"?Math.abs(b.log2Ratio)-Math.abs(a.log2Ratio):order==="frequency"?b[direction].occurrences-a[direction].occurrences:0)||b.evidence-a.evidence);
    }
    const marked=rows.filter(row=>row.isKey);
    return keynessExport({identity:JSON.stringify([this.#build.corpusVersion,this.#comparison,this.#hide,this.#view,this.#kind,this.#rate,this.#order,this.#ascending,this.#listOrder,this.#listSide]),
      addressable:this.#aId!==OWN&&this.#order==="evidence"&&!this.#ascending&&this.#listOrder==="evidence"&&this.#listSide==="a",
      result, rows, marked, labels:this.#labels(), ratio:this.#kind, rate:this.#rate,
      settings:[["Selection",this.#labels().join(" against ")],
        ...(this.#aId===OWN?[["Group A text numbers",this.#comparison.a.ids.map(i=>i+1).join(", ")] as [string,string]]:[]),
        ...(this.#bId===OWN&&this.#comparison.b?[["Group B text numbers",this.#comparison.b.ids.map(i=>i+1).join(", ")] as [string,string]]:[]),
        ["Include",TYPE_CLASSES.find(([id])=>id===this.#include)![1]],["Stopwords",this.#hide?"Excluded":"Included"],["Minimum occurrences","At least 20 in total across at least five distinct texts in the two groups combined"],
        ["Order",this.#view==="table"?({evidence:"Evidence",ratio:"Magnitude of ratio",shrunk:"Magnitude of shrunken ratio",ca:"Occurrences, "+this.#labels()[0],cb:"Occurrences, "+this.#labels()[1],ra:"Rate, "+this.#labels()[0],rb:"Rate, "+this.#labels()[1],ta:"Proportion of texts, "+this.#labels()[0],tb:"Proportion of texts, "+this.#labels()[1]}[this.#order])+(this.#ascending?", ascending":", descending"):this.#view==="texts"?"More frequent in "+this.#labels()[this.#listSide==="a"?0:1]+" first; "+({evidence:"Evidence",ratio:"Magnitude of ratio",frequency:"Occurrences, "+this.#labels()[this.#listSide==="a"?0:1]}[this.#listOrder])+", descending":"Evidence, descending"]]});
  }
  isKey(word:string):boolean|null{return this.#result?this.#result.rows.find(r=>r.word===word)?.isKey??null:null;}
  /** Choose a word that is compared. False when it is not. */
  choose(word:string):boolean{if(!this.#rows().some(r=>r.word===word))return false;this.#pick(word);return true;}
  #defaultPair():void{
    const groups=this.#groups.filter(g=>g.id!==OWN);
    for(const [i,a] of groups.entries()){
      const b=groups.slice(i+1).find(b=>canMark(a.ids.length,b.ids.length)&&!overlap(a.ids,b.ids));
      if(b){this.#aId=a.id;this.#bId=b.id;return;}
    }
  }
  #name(id:string):string{return id===OTHER?"the other texts":this.#groups.find(g=>g.id===id)?.name??"";}
  #labels():readonly[string,string]{return [this.#name(this.#aId),titleCase(this.#name(this.#bId))];}
  #allowedB():Group[]{const a=this.#groups.find(g=>g.id===this.#aId);return this.#groups.filter(g=>a&&g.id!==a.id&&!overlap(a.ids,g.ids));}
  #menus():void{
    const wantedA=this.#groups.map(g=>[g.id,g.name] as const), wantedB=[[OTHER,"the other texts"] as const,...this.#allowedB().filter(g=>g.id!==OWN).map(g=>[g.id,g.name] as const)];
    const change=(node:HTMLSelectElement,items:ReadonlyArray<readonly[string,string]>,value:string)=>{
      const key=JSON.stringify(items);if(node.dataset.options!==key){node.replaceChildren(...items.map(([id,name])=>html("option",{value:id},name)));node.dataset.options=key;}node.value=value;
    };
    change(this.#a,wantedA,this.#aId);change(this.#b,wantedB,this.#bId);
  }
  #announce(replace=false):void{if(this.#active)this.#location?.({a:this.#name(this.#aId),b:this.#bId===OTHER?OTHER:this.#name(this.#bId),view:this.#view,word:this.#chosen,...(this.#include!=="alphabetic"?{include:this.#include}:{}),...(this.#hide?{hideStopwords:true}:{}),...(this.#kind==="shrunken"?{ratioKind:this.#kind}:{}),...(this.#rate!=="none"?{rate:this.#rate}:{})},replace);}
  #ask(restoring=false):void{
    const a=this.#groups.find(g=>g.id===this.#aId),b=this.#groups.find(g=>g.id===this.#bId);
    this.#menus();this.#versus.hidden=!a;
    const query=a?{a:selected(a.ids),b:b?selected(b.ids):null,tokenClass:this.#include,language:this.#build.language}:null;
    const key=JSON.stringify([query,this.#total]);
    if(key===this.#queryKey&&this.#comparisonState!=="failed"){
      if(restoring&&this.#result){
        const shown=this.#rows();
        if(!shown.some(row=>row.word===this.#chosen))this.#chosen=(shown.find(row=>row.isKey)??shown[0])?.word??null;
        this.#readWord();this.#announce(true);
      }
      this.#render();this.#announce(restoring);return;
    }
    this.#queryKey=key;const revision=++this.#revision;this.#wordRevision++;this.#listRevision++;
    this.#comparison=query;this.#result=null;this.#chance=null;this.#chanceMessage="";this.#word=null;this.#lines=[];this.#details.clear();this.#mini.clear();this.#page=0;
    this.#message=!a?NO_GROUPS:a.ids.length<2||(b?b.ids.length:this.#total-a.ids.length)<2?"A descriptive comparison requires at least two texts in each group.":"Loading key words";
    const valid=!!query&&a!.ids.length>=2&&(b?b.ids.length:this.#total-a!.ids.length)>=2;
    this.#comparisonState=valid?"pending":"idle";
    this.#render();const cancelled=cancelKeyness().catch(()=>{});
    if(!valid){this.#announce(restoring);return;}
    this.#announce(restoring);
    void cancelled.then(()=>revision===this.#revision?this.#build.ask(()=>queryKeyness(query!,this.#build.config)):Promise.reject(new Error("Comparison replaced"))).then(result=>{
      if(revision!==this.#revision)return;
      this.#comparisonState="done";this.#result=result;this.#message="";this.#answered?.();
      const shown=this.#rows(), first=shown.find(r=>r.isKey)??shown[0];
      if(!shown.some(r=>r.word===this.#chosen))this.#chosen=first?.word??null;
      this.#render();this.#announce(true);this.#readWord();
      void this.#build.ask(()=>queryKeynessChance(query!,this.#build.config)).then(chance=>{
        if(revision===this.#revision){this.#chance=chance;this.#render();}
      },error=>{if(revision===this.#revision){this.#chanceMessage=String(error);this.#render();}});
    },error=>{if(revision===this.#revision){this.#comparisonState="failed";this.#message=String(error);this.#render();}});
  }
  #rows():KeynessRow[]{return this.#result?.rows.filter(r=>!this.#hide||!r.isStopword)??[];}
  #keys():KeynessRow[]{return this.#rows().filter(r=>r.isKey);}
  #pick(word:string):void{
    if(word===this.#chosen)return;
    this.#chosen=word;this.#word=null;this.#lines=[];this.#wordRevision++;this.#listRevision++;
    const row=this.#rows().find(r=>r.word===word);
    const direction=row?side(row):"neutral";
    if(row&&this.#view==="texts"&&row.isKey&&direction!=="neutral"&&this.#listSide!==direction){this.#listSide=direction;this.#page=0;this.#render();}
    else {if(this.#plot)highlight(this.#plot,word);this.#markChoice();this.#renderDetail();this.#renderShuffle();}
    this.#announce();this.#readWord();
  }
  #markChoice():void{this.#stage.querySelectorAll<HTMLElement>("[data-key-row]").forEach(node=>node.setAttribute("aria-selected",String(node.dataset.keyRow===this.#chosen)));this.#stage.querySelectorAll<HTMLElement>("button[data-key-pick]").forEach(node=>node.setAttribute("aria-pressed",String(node.dataset.keyPick===this.#chosen)));}
  #remember(word:string,detail:KeynessWordResult):void{
    this.#details.delete(word);this.#details.set(word,detail);
    // Keep the current list and selected word, not a table of every word by every text.
    while(this.#details.size>PAGE*2){
      const remove=[...this.#details.keys()].find(key=>key!==this.#chosen);
      if(remove===undefined)break;
      this.#details.delete(remove);
    }
  }
  #readWord():void{
    const word=this.#chosen,query=this.#comparison;if(!word||!query)return;
    const revision=this.#revision,serial=++this.#wordRevision;this.#listRevision++;
    const alive=()=>revision===this.#revision&&serial===this.#wordRevision;
    const request=this.#details.has(word)?Promise.resolve(this.#details.get(word)!):this.#build.ask(()=>queryKeynessWord({comparison:query,word},this.#build.config));
    void request.then(detail=>{
      if(!alive())return;
      this.#word=detail;this.#remember(word,detail);this.#renderDetail();this.#renderShuffle();
      if(this.#view==="texts")void this.#previews();
      const row=this.#rows().find(r=>r.word===word);
      const direction=row?side(row):"neutral";
      const texts=direction==="neutral"?[...detail.a,...detail.b]:detail[direction];
      const selection=selected(texts.map(t=>t.id));
      return this.#build.ask(()=>searchConcordance({query:word,selection,contextFilter:null,contextFilterDirection:"both",caseSensitive:false,sortKeys:["filePosition"],windowTokens:7,offset:0,limit:3,includeRows:true,includeDistribution:false,distributionOffset:0,distributionLimit:0},this.#build.corpusVersion,this.#build.config)).then(lines=>{
        if(alive()){this.#lines=lines.rows??[];this.#renderDetail();}
      });
    }).catch(error=>{if(alive()){this.#message=String(error);this.#renderDetail();}});
  }
  #render():void{
    if(!this.#active)return;
    this.#views.set(this.#view);this.#ratioField.set(this.#kind);this.#rateField.set(this.#rate);this.#ratioField.element.hidden=this.#view!=="estimates";
    if(this.#method.dataset.view!==this.#view){
      this.#method.dataset.view=this.#view;
      this.#method.replaceChildren(html("p",{},METHODS[this.#view]),html("p", {},
        html("a", { class: "key-link", href: SITE + "concepts/overview.html#keyness", target: "_blank", rel: "noopener" }, "Methods: Key words"),
        " and ", html("a", { class: "key-link", href: SITE + "concepts/validation.html#validation-key", target: "_blank", rel: "noopener" }, "Validation: Key words")),
        ...FORMULAS[this.#view].map(formula=>{
        const box=html("div",{class:"key-formula"});box.innerHTML=katex.renderToString(formula,{displayMode:true,throwOnError:false});return box;
      }));
    }this.#save.hidden=this.#view==="table";this.#save.disabled=!this.#result;
    const r=this.#result;this.#legend.replaceChildren();
    if(!r){
      // The sizes of the groups are known before the answer.
      const a=this.#groups.find(g=>g.id===this.#aId),b=this.#groups.find(g=>g.id===this.#bId);
      if(this.#comparison&&a&&a.tokens>0)this.#legend.append(...[[a.tokens,a.ids.length],b?[b.tokens,b.ids.length]:[this.#tokens-a.tokens,this.#total-a.ids.length]]
        .map(([tokens,count],i)=>html("p",{},html("b",{class:i===0?"a":"b"},this.#labels()[i]),` ${whole(tokens)} tokens in ${whole(count)} texts`)));
      this.#legend.append(html("p",{class:"key-wait"},this.#message));
      if(this.#comparisonState==="failed")this.#legend.append(button("key-link","Try again",()=>this.#ask()));
      this.#tools.hidden=true;this.#stage.replaceChildren();this.#caption.textContent="";this.#detail.replaceChildren();this.#detail.hidden=true;return;}
    this.#tools.hidden=false;
    this.#legend.append(...([r.a,r.b] as const).map((g,i)=>html("p",{},html("b",{class:i===0?"a":"b"},this.#labels()[i]),` ${whole(g.tokens)} tokens in ${whole(g.texts)} texts${g.contributingTexts===g.texts?"":` (${whole(g.contributingTexts)} with tokens)`}`)));
    if(!r.testAvailable)this.#legend.append(html("p",{},`No marks: the groups have ${whole(r.a.contributingTexts)} and ${whole(r.b.contributingTexts)} texts with tokens. Key words are marked when each group has from 20 to 160 texts with tokens and the larger has at most four times as many as the smaller.`));
    if(this.#message)this.#legend.append(html("p",{role:"status"},this.#message));
    const rows=this.#rows();
    if(this.#chosen&&!rows.some(row=>row.word===this.#chosen)){this.#chosen=(rows.find(row=>row.isKey)??rows[0])?.word??null;this.#word=null;this.#lines=[];this.#announce(true);this.#readWord();}
    const previous=this.#plot;
    const plotFocus=previous?.element===document.activeElement;
    this.#plot=null;this.#listRevision++;
    this.#stage.replaceChildren();this.#stage.className=`key-stage key-${this.#view}`;
    if(this.#view==="table"){this.#stage.append(this.#table());this.#caption.textContent=CAPTIONS.table;}
    else {
      this.#plotHost.replaceChildren();this.#sideHost.replaceChildren();
      this.#stage.append(this.#plotHost);
      if(this.#view!=="words")this.#stage.append(this.#sideHost);
      const width=Math.max(280,this.#plotHost.clientWidth||Math.min(900,this.element.clientWidth||900));
      const height=this.#view==="estimates"?Math.max(420,Math.min(620,window.innerHeight*.62)):this.#view==="texts"?Math.max(350,Math.min(640,width)):width<760?760:Math.max(430,Math.min(600,window.innerHeight*.62));
      this.#plot=this.#view==="estimates"?estimatePlot(r,rows,this.#chance,this.#kind,this.#labels(),this.#rate,width,height):this.#view==="texts"?textsPlot(r,rows,this.#labels(),this.#rate,width,height):wordsPlot(r,rows,this.#labels(),this.#rate,width,height,width<760);
      bindPlot(this.#plot,()=>this.#chosen,word=>this.#pick(word));this.#plotHost.append(this.#plot.element);
      if(plotFocus)this.#plot.element.focus({preventScroll:true});
      if(previous&&this.#view==="estimates"&&!matchMedia("(prefers-reduced-motion: reduce)").matches&&previous.element.getAttribute("aria-label")===this.#plot.element.getAttribute("aria-label")){
        const old=new Map(previous.points.map(p=>[p.row.word,p]));
        for(const mark of this.#plot.element.querySelectorAll<SVGCircleElement>("circle[data-point-word]")){
          const from=old.get(mark.dataset.pointWord??"");if(!from)continue;
          const x=Number(mark.getAttribute("cx")),y=Number(mark.getAttribute("cy"));
          if((x!==from.x||y!==from.y)&&typeof mark.animate==="function")mark.animate([{transform:`translate(${from.x-x}px,${from.y-y}px)`},{transform:"translate(0,0)"}],{duration:800,easing:"cubic-bezier(.2,.8,.2,1)"});
        }
      }
      if(this.#view==="estimates"){this.#renderShuffle();const values=this.#chance?.keyWordsByChance??[],mean=values.reduce((sum,n)=>sum+n,0)/Math.max(1,values.length);
        this.#caption.textContent=`${r.testAvailable?`${whole(r.keyWords)} key words among ${whole(r.wordsCompared)}.`:`${whole(r.wordsCompared)} words compared.`} ${values.length?`In ${values.length} full comparisons of shuffled texts, the numbers of key words were ${values.map(whole).join(", ")} (${rate(mean)} on average). `:""}${CAPTIONS.estimates}${this.#kind==="observed"
          ?`${rows.some(absent)?" Only here: words absent from the other group, which have no ratio.":""}${this.#chance?.bands.length?` Grey area: 95% and 99% of ratios pooled by frequency band over ${whole(this.#chance!.shuffles)} text shuffles.`:""}`
          :` Shrunken ratios: pulled towards 1 using the calibrated variance. The posterior interval is a normal approximation. ${whole(rows.filter(r=>r.shrunken===null).length)} words have no shrunken ratio.`}`;
      }else if(this.#view==="texts"){this.#sideHost.append(this.#list());this.#caption.textContent=CAPTIONS.texts;void this.#previews();}
      else this.#caption.textContent=`${CAPTIONS.words} ${this.#keys().length?`${whole(this.#plot.points.length)} of ${whole(r.keyWords)} key words, those with most evidence.`:`${whole(this.#plot.points.length)} of ${whole(rows.length)} words, those with most evidence. None is marked.`}`;
    }
    if(rows.some(r=>r.ratio!==null&&r.low===null))this.#caption.textContent+=" Intervals require five texts on each side, or ten on the smaller side when the larger has at least three times as many. Zero variation and occurrences confined to one text also give no interval.";
    if(this.#chanceMessage)this.#caption.textContent+=` ${this.#chanceMessage}`;
    const hidden=Math.max(0,r.keyWords-this.#keys().length);
    if(hidden)this.#caption.textContent+=` ${whole(hidden)} key words hidden.`;
    this.#markChoice();this.#renderDetail();
  }
  #renderShuffle():void{
    if(this.#view!=="estimates"||!this.#result)return;
    const chosen=this.#result.rows.find(r=>r.word===this.#chosen),shuffle=this.#word?.shuffle;
    this.#sideHost.replaceChildren(html("h3",{},"If chance had dealt the texts"));
    if(!chosen)return;
    if(!shuffle){this.#sideHost.append(html("p",{},"Loading the shuffles"));return;}
    const r=this.#result,alone=absent(chosen),own=this.#name(side(chosen)==="a"?this.#aId:this.#bId);
    const far=alone?(side(chosen)==="a"?shuffle.allInA:shuffle.noneInA):shuffle.atLeastAsLarge,shuffles=whole(shuffle.shuffles),word=html("b",{class:side(chosen)},chosen.word);
    const says=alone
      ?far?[`In `,html("b",{},whole(far)),` of ${shuffles} shuffles ${own} had all the occurrences of `,word,"."]:[`In ${shuffles} shuffles ${own} `,html("b",{},"never")," had all the occurrences of ",word,"."]
      :far?["In ",html("b",{},whole(far)),` of ${shuffles} shuffles the ratio of `,word," is as large as the one observed."]:[`In ${shuffles} shuffles the ratio of `,word," was ",html("b",{},"never")," as large as the one observed."];
    const outside=alone||shuffle.noneInA+shuffle.allInA>0;
    this.#sideHost.append(html("p",{},...says),histogram(shuffle,this.#labels(),chosen,Math.max(280,this.#sideHost.clientWidth||400)),
      html("p",{class:"key-caption"},`The ${whole(r.a.contributingTexts+r.b.contributingTexts)} texts with tokens are dealt again to two groups of ${whole(r.a.contributingTexts)} and ${whole(r.b.contributingTexts)}, and the ratio is calculated each time. Grey: ratios for this word in ${shuffles} shuffles. Line: the observed ratio.${outside?` Outside the thin lines: ${this.#name(this.#aId)} has none or all of the occurrences, and there is no ratio.`:""}`));
  }
  #sorted(rows:KeynessRow[]):KeynessRow[]{
    const r=this.#result!;
    const value=(x:KeynessRow)=>{
      switch(this.#order){
        case "evidence":return x.evidence;
        case "ratio":return Math.abs(x.log2Ratio);
        case "shrunk":return x.shrunken===null?-Infinity:Math.abs(x.shrunken);
        case "ca":return x.a.occurrences;
        case "cb":return x.b.occurrences;
        case "ra":return proportional(x.a.occurrences,r.a.tokens,Number(this.#rate));
        case "rb":return proportional(x.b.occurrences,r.b.tokens,Number(this.#rate));
        case "ta":return x.a.texts/r.a.texts;
        case "tb":return x.b.texts/r.b.texts;
      }
    };
    return [...rows].sort((x,y)=>(this.#ascending?1:-1)*(value(x)-value(y))||y.evidence-x.evidence||x.word.localeCompare(y.word));
  }
  #clampPage(total:number):void{this.#page=Math.min(Math.max(0,this.#page),Math.max(0,Math.ceil(total/PAGE)-1));}
  #pagination(total:number):HTMLElement{
    const pages=Math.max(1,Math.ceil(total/PAGE));const prev=button("key-link","Previous",()=>{this.#page--;this.#render();}),next=button("key-link","Next",()=>{this.#page++;this.#render();});
    prev.disabled=this.#page<=0;next.disabled=this.#page+1>=pages;
    return html("div",{class:"key-pages"},prev,html("span",{},`${this.#page+1} of ${pages}`),next);
  }
  #table():HTMLElement{
    const rows=this.#sorted(this.#allWords||!this.#result!.testAvailable?this.#rows():this.#rows().filter(r=>r.isKey||r.directionDisagreement)),r=this.#result!,head=(key:Sort,name:string,attrs:Record<string,string|number>={})=>html("th",{...attrs,"aria-sort":this.#order===key?(this.#ascending?"ascending":"descending"):null},button("key-head",name,()=>{this.#ascending=this.#order===key?!this.#ascending:false;this.#order=key;this.#page=0;this.#render();}));
    const fixed=(name:string)=>html("th",{rowspan:2},name);
    const withRate=this.#rate!=="none",columnsPerGroup=withRate?4:3;
    const top=html("tr",{},fixed("Word"),fixed("More in"),head("ratio","Ratio",{rowspan:2}),fixed("95% interval"),head("shrunk","Shrunken",{rowspan:2}),head("evidence","Evidence",{rowspan:2}),fixed("Adjusted p-value"),html("th",{colspan:columnsPerGroup,class:"a"},this.#labels()[0]),html("th",{colspan:columnsPerGroup,class:"b"},this.#labels()[1]));
    const columns=html("tr",{},head("ca","Occurrences"),withRate?head("ra",titleCase(rateLabel(this.#rate))):null,head("ta","Texts"),html("th",{},"DP (random mean)"),head("cb","Occurrences"),withRate?head("rb",titleCase(rateLabel(this.#rate))):null,head("tb","Texts"),html("th",{},"DP (random mean)"));
    const cell=(n:string,cls?:string)=>html("td",{class:cls},n);
    this.#clampPage(rows.length);
    const body=html("tbody",{},...rows.slice(this.#page*PAGE,(this.#page+1)*PAGE).map(row=>html("tr",{"data-key-row":row.word,"aria-selected":String(row.word===this.#chosen)},
      html("td",{},button("key-row-word",row.word,()=>this.#pick(row.word)),row.directionDisagreement?html("small",{},"Directions disagree"):null),cell(side(row)==="neutral"?"":this.#labels()[side(row)==="a"?0:1],side(row)),cell(ratio(row)),cell(interval(row)),cell(row.shrunken===null?"Not available":times(row.shrunken)),cell(whole(row.evidence)),cell(row.adjustedP===null?"Not tested":row.adjustedP.toPrecision(3)),
      cell(whole(row.a.occurrences)),withRate?cell(rate(proportional(row.a.occurrences,r.a.tokens,Number(this.#rate)))):null,cell(`${whole(row.a.texts)} (${Math.round(100*row.a.texts/r.a.texts)}%)`),cell(dpPair(row.a.dp,row.a.randomDp)),
      cell(whole(row.b.occurrences)),withRate?cell(rate(proportional(row.b.occurrences,r.b.tokens,Number(this.#rate)))):null,cell(`${whole(row.b.texts)} (${Math.round(100*row.b.texts/r.b.texts)}%)`),cell(dpPair(row.b.dp,row.b.randomDp)))));
    const all=tick("Show all words",this.#allWords,value=>{this.#allWords=value;this.#page=0;this.#render();});
    return html("div",{class:"key-table-wrap"},all.element,html("div",{class:"key-table-scroll",tabindex:0,role:"region","aria-label":"Table"},html("table",{class:"words-table key-table","aria-label":"Key words"},html("thead",{},top,columns),body)),
      rows.length?this.#pagination(rows.length):html("p",{},"No word reaches the evidence required."));
  }
  #list():HTMLElement{
    const keys=this.#result!.testAvailable?this.#keys():this.#rows(),rows=keys.filter(r=>side(r)===this.#listSide);
    if(this.#listOrder==="ratio")rows.sort((a,b)=>Math.abs(b.log2Ratio)-Math.abs(a.log2Ratio)||b.evidence-a.evidence);
    if(this.#listOrder==="frequency")rows.sort((a,b)=>b[this.#listSide].occurrences-a[this.#listSide].occurrences||b.evidence-a.evidence);
    const bar=segments("More in",(["a","b"] as const).map((s,i)=>[s,`More in ${this.#labels()[i]} (${whole(keys.filter(r=>side(r)===s).length)})`] as const),this.#listSide,s=>{this.#listSide=s;this.#page=0;this.#render();});
    const order=picker("Order",[["evidence","evidence"],["ratio","ratio"],["frequency","frequency"]] as const,this.#listOrder,value=>{this.#listOrder=value;this.#page=0;this.#render();});
    this.#clampPage(rows.length);
    const cells=rows.slice(this.#page*PAGE,(this.#page+1)*PAGE).map(row=>{
      const data=this.#details.get(row.word),mini=this.#mini.get(row.word),p=row[this.#listSide],other=this.#listSide==="a"?"b":"a",q=row[other];
      const extra=this.#rate==="none"?null:html("small",{},`${rate(proportional(p.occurrences,this.#result![this.#listSide].tokens,Number(this.#rate)))} / ${rate(proportional(q.occurrences,this.#result![other].tokens,Number(this.#rate)))} ${rateLabel(this.#rate)}`);
      return button("key-list-row",[html("span",{class:"key-row-word"},row.word),html("span",{class:"key-mini","data-key-mini":row.word},data?skyline(data.a,data.b):mini?skylineCounts(mini.a,mini.b,mini.aTexts,mini.bTexts):null),html("span",{},ratio(row),html("small",{},interval(row))),html("span",{class:"key-list-occurrences"},`${whole(p.occurrences)} / ${whole(q.occurrences)}`,extra)],()=>this.#pick(row.word),{"data-key-pick":row.word,"aria-pressed":String(row.word===this.#chosen)});
    });
    return html("div",{class:"key-list"},html("div",{class:"key-list-controls"},bar.element,order.element),
      html("div",{class:"key-list-head"},...["Word","Every text","Ratio, 95% interval","Occurrences"].map(t=>html("span",{},t))),...cells,
      rows.length?this.#pagination(rows.length):html("p",{},"No word reaches the evidence required."));
  }
  async #previews():Promise<void>{
    if(!this.#comparison||!this.#active||this.#view!=="texts"||!this.#word)return;
    const revision=++this.#listRevision,query=this.#comparison;
    const nodes=[...this.#sideHost.querySelectorAll<HTMLElement>("[data-key-mini]")];
    const draw=(node:HTMLElement)=>{
      const word=node.dataset.keyMini!,detail=this.#details.get(word),mini=this.#mini.get(word);
      if(detail)node.replaceChildren(skyline(detail.a,detail.b));
      else if(mini)node.replaceChildren(skylineCounts(mini.a,mini.b,mini.aTexts,mini.bTexts));
    };
    const words=nodes.map(node=>node.dataset.keyMini!).filter(word=>!this.#details.has(word)&&!this.#mini.has(word));
    nodes.forEach(draw);
    if(!words.length)return;
    try{
      const result=await this.#build.ask(()=>queryKeynessPreviews({comparison:query,words},this.#build.config));
      if(revision!==this.#listRevision)return;
      for(const row of result.rows){
        this.#mini.delete(row.word);
        this.#mini.set(row.word,{a:row.a,b:row.b,aTexts:result.aTexts,bTexts:result.bTexts});
      }
      while(this.#mini.size>PAGE*2)this.#mini.delete(this.#mini.keys().next().value!);
      nodes.forEach(draw);
    }catch{ /* A preview is optional; it never changes the comparison. */ }
  }
  /** Every text with the chosen word, as in Dispersion. */
  #texts(data:KeynessWordResult):HTMLElement{
    const groups=textRows(data.a,data.b,this.#labels()),plot=html("div",{class:"corpus-plot-area"}),target=svg("svg",{class:"key-plot corpus-plot",role:"group",tabindex:0,"aria-label":"Occurrences of the word in each text, by group"});
    const caption=html("p",{class:"key-caption"},`Occurrences, one dot per text that contains the word. Texts with the same number are spread around it. The vertical mark is the median of all texts in the group, including those without the word.`);
    const box=html("div",{class:"key-text-rows"},plot,caption);
    plot.append(target);this.#detail.append(box);
    const width=Math.max(280,plot.clientWidth||530),drawing=drawDispersion(groups,"none",{width,scale:textScale()});
    const tokens=new Map([...data.a,...data.b].map(t=>[t.id,t] as const));
    // A rate is added to the occurrences and does not move the dots.
    drawing.points.forEach((point,index)=>{const text=tokens.get(drawing.ids[index])!;point.lines[0]+=optionalRate(text.occurrences,text.tokens,this.#rate);});
    target.setAttribute("viewBox",`0 0 ${width} ${drawing.height}`);target.append(...drawing.marks);
    new PointExplorer({target,plot,holds:false,count:()=>drawing.points.length,point:index=>drawing.points[index],nearest:(x,y)=>dotAt(drawing,x,y),step:(from,key)=>stepAlong(from,key,drawing.points.length),openWord:()=>{/* The word is already chosen. */},announce:text=>{this.#announcer.textContent=text;}});
    return box;
  }
  #renderDetail():void{
    const row=this.#rows().find(r=>r.word===this.#chosen);this.#detail.hidden=!row;
    this.#detail.replaceChildren();if(!row)return;
    const s=side(row),data=this.#word,r=this.#result!;
    const names={a:this.#name(this.#aId),b:this.#name(this.#bId)};
    const count=(g:"a"|"b",first:boolean)=>`${row[g].occurrences===0?"none":whole(row[g].occurrences)}${row[g].occurrences>0&&first?" occurrences":""}${optionalRate(row[g].occurrences,r[g].tokens,this.#rate)} in ${names[g]}`;
    const first=absent(row)&&s!=="neutral"?s:"a",second=first==="a"?"b":"a";
    const summary=html("div",{class:"key-summary"},html("h2",{class:s},row.word),
      html("p",{},`${count(first,true)}, ${count(second,false)}.`),
      absent(row)?null:s==="neutral"?html("p",{},"The rates are equal. ",html("small",{},`95% interval: ${interval(row)}.`)):html("p",{},html("b",{class:s},`${ratio(row)} times`),` more frequent in ${names[s]}. `,html("small",{},`95% interval: ${interval(row)}.`)));
    if(this.#view==="estimates"&&this.#kind==="shrunken")summary.append(row.shrunken===null||row.shrunkenLow===null||row.shrunkenHigh===null
      ?html("p",{},"Shrunken ratio not available.")
      :html("p",{},`Shrunken ratio (${names.a} / ${names.b}): ${Number((2**row.shrunken).toPrecision(6))}. `,html("small",{},`Normal approximation to the posterior interval: ${Number((2**row.shrunkenLow).toPrecision(6))} to ${Number((2**row.shrunkenHigh).toPrecision(6))}.`)));
    if(row.directionDisagreement){
      summary.append(html("p",{},"The fitted and observed directions disagree. The word is not marked as key."),
        html("p",{},`Fitted occurrences per token: ${Number(row.fittedRateA.toPrecision(6))} in ${names.a}, ${Number(row.fittedRateB.toPrecision(6))} in ${names.b}.`));
      if(data)summary.append(html("p",{},data.directionInfluence
        ?`Removing ${data.directionInfluence.title} resolves the disagreement.`
        :"No single text resolves the disagreement."));
    }
    this.#detail.append(summary);
    if(!data){this.#detail.append(html("p",{role:"status"},this.#message||"Loading the texts"));return;}
    this.#detail.append(this.#texts(data));
    const max=Math.max(1,...data.subcorpora.map(g=>Math.max(g.occurrences,g.expectedOccurrences)));
    const selectedA=new Set(this.#comparison?.a.ids??[]),selectedB=this.#comparison?.b?new Set(this.#comparison.b.ids):null;
    const groups=html("div",{class:"key-subcorpora"},...data.subcorpora.flatMap(g=>{
      const group=this.#groups.find(x=>x.path!==undefined&&x.path===g.path)||this.#groups.find(x=>x.path===undefined&&x.name===g.name);
      const cls=group&&group.ids.every(id=>selectedA.has(id))?"a":group&&group.ids.every(id=>selectedB?selectedB.has(id):!selectedA.has(id))?"b":"neutral";
      const name=group?.name??g.name??"Other texts";
      const tip=`${name}: ${whole(g.occurrences)} occurrences, ${rate(g.expectedOccurrences)} expected; ${whole(g.tokens)} tokens in ${whole(g.texts)} texts${optionalRate(g.occurrences,g.tokens,this.#rate)}`;
      const observed=g.occurrences/max*100,expected=g.expectedOccurrences/max*100;
      return [html("span",{},name),html("span",{class:"key-sub-bar",title:tip},svg("svg",{viewBox:"0 0 100 16",preserveAspectRatio:"none",role:"img","aria-label":tip},
        svg("rect",{class:cls,y:4,width:observed,height:8}),svg("line",{class:"key-expected",x1:expected,x2:expected,y1:0,y2:16}))),
        html("span",{},whole(g.occurrences),this.#rate==="none"?null:html("small",{},optionalRate(g.occurrences,g.tokens,this.#rate).trim()))];
    }));
    const concordance=html("div",{class:"key-lines"},...this.#lines.map(line=>html("div",{class:"key-kwic"},html("span",{},...labelNodes(line.leftText??line.leftContext.join(" "))),html("b",{class:s},...labelNodes(line.nodeText??line.node)),html("span",{},...labelNodes(line.rightText??line.rightContext.join(" "))))),button("key-link","Open in Search",()=>this.#search(row.word,false)));
    this.#detail.append(html("div",{class:"key-by"},html("div",{},groups,html("p",{class:"key-caption"},"Line: expected from the tokens")),concordance));
  }
}
