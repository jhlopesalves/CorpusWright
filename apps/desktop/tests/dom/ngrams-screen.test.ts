import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NgramsScreen, type NgramsState } from "../../src/features/analyse/ngrams/screen";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { WHOLE_CORPUS } from "../../src/features/analyse/scope/choice";
import { knownAnswers } from "../known-corpus";
import type { NgramsSummaryResult } from "../../src/generated/NgramsSummaryResult";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../src/app/system-ipc", () => ({ invoke, listen: vi.fn() }));
const config = createDefaultCleaningConfig();
const point = { count: 7, texts: 2, baseTexts: 3,contributingTexts:3, baseTokens: 1000, ratePerMillion: 7000,
  lowPerMillion: 3000, highPerMillion: 9000, dp: .26, randomDp: 0.1 };
const summary = (input: string): NgramsSummaryResult => ({
  segments: [{ text: input, role: "queryText", queryIndex: 0 }], omittedQueries: 0,
  multiCorpus: false, datesComparable: false, selectedTexts:3, selectedTokens:1000, shareOfFirst: null,
  queries: [{ text: input, invalidReason: null, requiresAnnotation: input.startsWith("["),
    noMatchingSubcorpus: false, usesLemma: input.startsWith("["), stats: point, ratioToFirst: null, pair: null }],
  rows: [],
});
let root: HTMLElement, screen: NgramsScreen, state: NgramsState;
const actions = { build: vi.fn(), annotate: vi.fn(), openPrepare: vi.fn(), location: vi.fn() };
const settle = async (): Promise<void> => { for (let i=0;i<8;i++) await new Promise(resolve=>setTimeout(resolve)); };
const one = <T extends Element = HTMLElement>(selector: string): T => root.querySelector<T>(selector)!;
async function enter(input: string): Promise<void> {
  one<HTMLInputElement>("input").value=input;
  one("form").dispatchEvent(new Event("submit", {bubbles:true,cancelable:true}));
  await settle();
}
beforeEach(async () => {
  vi.spyOn(HTMLElement.prototype,"clientWidth","get").mockReturnValue(1200);
  invoke.mockReset().mockImplementation(async (name: string,args: {input?:string;query?:{input:string;bins?:number}}) => {
    if(name==="cancel_ngrams_command")return null;
    if(name==="parse_ngrams_input_command")return {segments:[{text:args.input,role:"queryText",queryIndex:0}],omittedQueries:0};
    if(name==="query_ngrams_summary_command")return summary(args.query!.input);
    if(name==="query_ngrams_sequences_command")return {corpusName:"Test",length:3,totalSequences:1,offset:0,limit:100,groups:["Letters"],selectedTexts:3,selectedTokens:1000,groupTokens:[1000],rows:[{text:"the garden path",count:7,texts:2,dp:.26, randomDp: 0.1,groupCounts:[7]}]};
    if(name==="query_ngrams_places_command")return args.query?.bins===1000?{bins:1000,parts:[],series:[Array.from({length:1000},(_,i)=>i<7?1:0)]}:{bins:3,parts:[],series:[[2,3,2]]};
    throw Error(name);
  });
  document.body.innerHTML='<section class="corpus-view ngrams-view"></section>';
  root=document.body.firstElementChild as HTMLElement;
  state={ overview:knownAnswers.overview,config,building:false,stale:false,progress:null,notice:null,run:1,
    build:{config,corpusVersion:1,language:"en",ask:question=>question()},scope:WHOLE_CORPUS,project:"Test",annotation:"missing" };
  screen=new NgramsScreen(root,actions);
  screen.render(state); await settle();
});
afterEach(()=>{screen.reset();document.body.replaceChildren();vi.restoreAllMocks();});

describe("N-grams screen",()=>{
  it("opens recurrent sequences and switches to the core's summary",async()=>{
    expect(root.textContent).toContain("the garden path");
    expect(screen.exportSource()?.variant).toBe("sequences");
    await enter("look at");
    expect(one(".ngrams-legend").textContent).toContain("7 occurrences");
    expect(one('[role="tab"][aria-selected="true"]').textContent).toBe("Frequency");
    expect(root.querySelector(".ngrams-figure")).not.toBeNull();
    expect(screen.exportSource()?.variant).toBe("frequency");
    expect(invoke.mock.calls.find(([name])=>name==="query_ngrams_summary_command")?.[1].query.selection).toEqual(WHOLE_CORPUS.selection);
  });
  it("shows occurrences, and a rate only beside them when it is chosen",async()=>{
    const choose=async(value:string)=>{const field=[...root.querySelectorAll("select")].find(each=>each.closest("label")?.textContent?.startsWith("Rate"))!;field.value=value;field.dispatchEvent(new Event("change",{bubbles:true}));await settle();};
    const cells=()=>[...root.querySelectorAll("tbody td")].map(each=>each.textContent);
    expect(root.textContent).not.toMatch(/per million tokens/i);
    expect(cells().at(-1)).toBe("7");
    await choose("10000");
    expect(cells().at(-1)).toBe("7 (70)");
    await choose("none");
    await enter("look at");
    expect(one(".ngrams-legend").textContent).toContain("1,000 tokens, DP 0.26");
    expect(root.textContent).not.toMatch(/per million tokens/i);
    expect(one(".ngrams-figure .ngrams-number").textContent).toBe("7");
    await choose("1000000");
    expect(one(".ngrams-legend").textContent).toContain("7 occurrences");
    expect(one(".ngrams-legend").textContent).toContain("7,000 per million");
    expect(one(".ngrams-figure .ngrams-number").textContent).toBe("7");
    expect(one(".ngrams-figure circle ~ .ngrams-axis").textContent).toBe("7,000");
  });
  it("offers annotation without inventing a count and uses the core's segments",async()=>{
    await enter("[look]");
    expect(one(".ngrams-legend").textContent).toContain("Lemmas require annotation");
    expect(root.querySelector(".ngrams-figure")).toBeNull();
    expect(screen.exportSource()).toBeNull();
    Array.from(root.querySelectorAll("button")).find(b=>b.textContent==="Annotate corpus")!.click();
    expect(actions.annotate).toHaveBeenCalled();
    expect(one(".ngrams-mirror").textContent).toContain("[look]");
  });
  it("discards an old summary while a newer query is answered",async()=>{
    let release:(value:NgramsSummaryResult)=>void=()=>{};
    const base=invoke.getMockImplementation()!;
    invoke.mockImplementation((name,args)=>name==="query_ngrams_summary_command"&&args.query.input==="old"
      ? new Promise(resolve=>{release=resolve;}) : base(name,args));
    await enter("old");
    await enter("new");
    release(summary("old"));await settle();
    expect(one(".ngrams-legend").textContent).toContain("new");
    expect(one(".ngrams-legend").textContent).not.toContain("old");
  });
  it("uses the selected texts and applies the returned dispersion bins",async()=>{
    await enter("look at");
    screen.render({...state,scope:{selection:{allDocuments:false,ids:[1],excludedIds:[]},subcorpus:null,ids:new Set([1]),name:"1 text"}});
    await settle();
    Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(b=>b.textContent==="Dispersion")!.click();
    await settle();
    const calls=invoke.mock.calls.filter(([name])=>name==="query_ngrams_places_command");
    expect(calls.at(-1)?.[1].query.selection.ids).toEqual([1]);
    expect(one(".ngrams-figure").getAttribute("aria-label")).toBe("Places of each phrase in the corpus");
    expect(screen.exportSource()?.variant).toBe("dispersion");
    const result=await screen.exportSource()!.read({kind:"data",format:"xlsx",rows:"all",context:10,seed:1,columns:new Set()},new AbortController().signal);
    expect(result.rows).toHaveLength(1000);
    expect(result.rows.reduce((n,r)=>n+Number(r[4]),0)).toBe(7);
    expect(invoke.mock.calls.filter(([name])=>name==="query_ngrams_places_command").at(-1)?.[1].query.bins).toBe(1000);

  });
  it("shows the whole context of each line and marks the one whose text is open",async()=>{
    HTMLElement.prototype.scrollIntoView=vi.fn();
    const base=invoke.getMockImplementation()!;
    const left=["one","two","three","four","five","six","seven"],right=["eight","nine","ten","eleven","twelve"];
    const row={documentIndex:0,sourcePath:"a.txt",displayName:"a.txt",tokenIndex:7,nodeTokenLength:2,leftContext:left,node:"look at",
      rightContext:right,leftText:left.join(" ")+" ",nodeText:"look at",rightText:" "+right.join(" ")};
    const lines=[0,1].map(()=>({row,corpusId:"primary",corpusName:"Test",subcorpus:"",title:"A text",markedTokens:[]}));
    invoke.mockImplementation((name,args)=>name==="query_ngrams_lines_command"
      ? Promise.resolve({queryIndex:0,totalLines:2,offset:0,limit:24,rows:lines}) : base(name,args));
    await enter("look at");
    Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(b=>b.textContent==="Concordance")!.click();
    await settle();
    expect(one(".ngrams-line .is-left").textContent).toContain("one two three four");
    expect(one(".ngrams-line .is-right").textContent).toContain("eleven twelve");
    expect(one(".ngrams-paging").hidden).toBe(true);
    expect(screen.exportSource()?.id).toBe("ngrams-lines");
    root.querySelectorAll<HTMLButtonElement>(".ngrams-line")[1].click();await settle();
    expect([...root.querySelectorAll(".ngrams-line")].map(line=>line.getAttribute("aria-current"))).toEqual([null,"true"]);
  });
});
