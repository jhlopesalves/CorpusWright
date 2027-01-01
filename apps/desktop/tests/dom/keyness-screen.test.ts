import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KeynessPage } from "../../src/features/analyse/keyness/screen";
import { bindPlot, estimatePlot, highlight, relation, wordsPlot } from "../../src/features/analyse/keyness/figures";
import { WHOLE_CORPUS, type Scope, type Subcorpus } from "../../src/features/analyse/scope/choice";
import type { KeynessResult, KeynessWordResult } from "../../src/features/analyse/ipc";
import type { KeynessRow } from "../../src/generated/KeynessRow";
import type { ListSettings } from "../../src/features/analyse/words/lists";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../src/app/system-ipc",()=>({invoke,listen:vi.fn()}));
const groups: Subcorpus[]=[
  {name:"Reports",ids:[0,1,2,3,4,5],tokens:600,path:"reports"},
  {name:"Letters",ids:[6,7,8,9,10,11],tokens:500,path:"letters"},
  {name:"Other",ids:[12,13],tokens:100,path:"other"},
];
const list:ListSettings={query:"",include:"includeSingles",hideStopwords:false,caseSensitive:false,matchMode:"contains",upos:"",minimum:1};
const row=(word:string,score:number,log2Ratio:number,stop=false):KeynessRow=>({
  word,a:{occurrences:40,texts:6,dp:.2, randomDp: 0.1},b:{occurrences:10,texts:5,dp:.3, randomDp: 0.1},
  evidence:score,adjustedP:.001,isKey:true,fittedRateA:.04,fittedRateB:.02,directionDisagreement:false,isStopword:stop,log2Ratio,ratio:2**log2Ratio,low:2**(log2Ratio-1),high:2**(log2Ratio+1),shrunken:log2Ratio*.89,shrunkenLow:log2Ratio-1,shrunkenHigh:log2Ratio+1,
});
const answer:KeynessResult={a:{texts:6,contributingTexts: 6, tokens:600},b:{texts:8,contributingTexts: 8, tokens:600},wordsCompared:3,testAvailable:true,keyWords:3,rows:[row("garden",82,3),row("road",64,-2),row("the",51,1,true)]};
const detail=(word:string):KeynessWordResult=>({
  word,a:[{id:0,title:"Garden",occurrences:4,tokens:80}],b:[{id:6,title:"Roads",occurrences:2,tokens:80}],
  subcorpora:[{name:"reports",path:"reports",occurrences:4,tokens:80,texts:1,expectedOccurrences:3},{name:"letters",path:"letters",occurrences:2,tokens:80,texts:1,expectedOccurrences:3}],
  directionInfluence:null,shuffle:{counts:[2,4,10,20,4],noneInA:0,allInA:0,log2Extent:4,observed:3,atLeastAsLarge:2,shuffles:2000},
});
const config=createDefaultCleaningConfig();
let page:KeynessPage;
const search=vi.fn();
const location=vi.fn();
let host:HTMLElement;
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setTimeout(resolve));};
const click=(name:string)=>{const button=[...host.querySelectorAll("button")].find(el=>el.textContent===name);if(!button)throw new Error(name);button.click();};
const open=(scope:Scope=WHOLE_CORPUS,subcorpora=groups,settings=list,total=14)=>page.open({scope,subcorpora,list:settings,total,tokens:1200});
const chosen=()=>host.querySelector(".key-summary h2")?.textContent;
const asked=(command:string)=>invoke.mock.calls.filter(([name])=>name===command);
const choose=async(label:string,value:string)=>{const control=host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;control.value=value;control.dispatchEvent(new Event("change"));await settle();};
beforeEach(()=>{
  invoke.mockReset().mockImplementation(async(command:string,args:{query?:{word?:string;words?:string[]}})=>{
    if(command==="query_keyness_command")return answer;
    if(command==="query_keyness_chance_command")return {bands:[{rate:10,q95:2,q99:3}],keyWordsByChance:[0,1],shuffles:300};
    if(command==="query_keyness_word_command")return detail(args.query!.word!);
    if(command==="query_keyness_previews_command")return {aTexts:6,bTexts:8,rows:args.query!.words!.map(word=>({word,a:[4],b:[2]}))};
    if(command==="search_concordance_command")return {rows:[{leftContext:["the"],node:"garden",rightContext:["grows"]}]};
    if(command==="cancel_keyness_command")return null;
    throw new Error(command);
  });
  search.mockClear();location.mockClear();
  host=document.createElement("section");document.body.append(host);
  page=new KeynessPage({config,corpusVersion:1,language:"en",ask:question=>question()},search,location);
  host.append(page.question,page.element);
});
afterEach(()=>{page.close();host.remove();});
it("uses the largest group and leaves the stored selection untouched",async()=>{
  open();await settle();
  expect(asked("query_keyness_command").at(-1)?.[1].query).toMatchObject({a:{ids:[0,1,2,3,4,5]},b:null,tokenClass:"includeSingles",language:"en"});
  expect(chosen()).toBe("garden");
  expect(host.querySelector(".key-band")).not.toBeNull();
  click("Table");await settle();
  expect(host.querySelectorAll("tbody tr")).toHaveLength(3);
  expect(host.querySelector(".key-summary h2")?.textContent).toBe("garden");
  click("road");await settle();expect(chosen()).toBe("road");
  click("Texts");await settle();
  expect(host.querySelector(".key-mini svg")).not.toBeNull();
  click("Words");await settle();expect(chosen()).toBe("road");
  click("Estimates");await settle();expect(chosen()).toBe("road");
  click("Open in Search");expect(search).toHaveBeenCalledWith("road",false);
  expect(WHOLE_CORPUS.selection.allDocuments).toBe(true);
});
it("does not repeat tests when stopwords are hidden",async()=>{
  open();await settle();click("Table");
  const number=asked("query_keyness_command").length;
  open(WHOLE_CORPUS,groups,{...list,hideStopwords:true});await settle();
  expect(asked("query_keyness_command")).toHaveLength(number);
  expect(host.querySelectorAll("tbody tr")).toHaveLength(2);
  expect(host.textContent).not.toContain("51");
  open(WHOLE_CORPUS,groups,{...list,include:"alphabetic"});await settle();
  expect(asked("query_keyness_command")).toHaveLength(number+1);
});
it("starts with selected texts and excludes overlapping comparisons",async()=>{
  const ids=new Set([0,1,6,7]);
  const scope:Scope={selection:{allDocuments:false,ids:[...ids],excludedIds:[]},subcorpus:null,ids,name:"4 texts"};
  open(scope);await settle();
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="Group"]')!.value).toBe("selected");
  expect([...host.querySelectorAll('select[aria-label="Compared with"] option')].map(e=>e.textContent)).toEqual(["the other texts","Other"]);
  expect(asked("query_keyness_command").at(-1)?.[1].query.a.ids).toEqual([0,1,6,7]);
  await choose("Compared with","g2");
  expect(asked("query_keyness_command").at(-1)?.[1].query.b.ids).toEqual([12,13]);
  expect(scope.ids).toEqual(ids);
});
it("never displays the numbers of a replaced comparison",async()=>{
  let release:(r:KeynessResult)=>void=()=>{};
  invoke.mockImplementationOnce(async()=>null).mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  open();await settle();
  await choose("Group","g1");expect(chosen()).toBe("garden");
  release({...answer,rows:[row("stale",100,3)]});await settle();
  expect(host.textContent).not.toContain("stale");
});
it("handles no subcorpora, one-text groups and a comparison with no key words",async()=>{
  open(WHOLE_CORPUS,[]);await settle();
  expect(host.textContent).toContain("This corpus has no subcorpora.");
  expect(asked("query_keyness_command")).toHaveLength(0);
  open(WHOLE_CORPUS,[{name:"Single",ids:[0],tokens:999},{name:"Rest",ids:[1,2],tokens:100}],list,3);await settle();
  expect(host.textContent).toContain("A descriptive comparison requires at least two texts in each group.");
  const noKeys={...answer,keyWords:0,rows:answer.rows.map(r=>({...r,isKey:false}))};
  invoke.mockImplementationOnce(async()=>null).mockImplementationOnce(async()=>noKeys);
  open(WHOLE_CORPUS,groups);await settle();click("Table");
  expect(host.textContent).toContain("No word reaches the evidence required.");
  const all=[...host.querySelectorAll("label")].find(el=>el.textContent==="Show all words")!.querySelector("input")!;
  all.click();await settle();expect(host.querySelectorAll("tbody tr")).toHaveLength(3);
  click("Words");expect(host.querySelector(".key-plot")).not.toBeNull();
  click("Method");expect(host.querySelector(".key-method .katex")).not.toBeNull();
});
it("offers forty groups without abbreviating their names",async()=>{
  const many=Array.from({length:40},(_,i)=>({name:`Subcorpus ${i} ${"long name ".repeat(5)}`,ids:[2*i,2*i+1],tokens:100-i}));
  open(WHOLE_CORPUS,many,list,80);await settle();
  expect(host.querySelectorAll('select[aria-label="Group"] option')).toHaveLength(40);
  expect(host.querySelectorAll('select[aria-label="Compared with"] option')).toHaveLength(40);
});

it("shows occurrences first and adds rates without moving the points or changing the question",async()=>{
  open();await settle();
  const read=()=>[host.querySelector(".key-stage")?.textContent,host.querySelector(".key-detail")?.textContent,host.querySelector(".key-caption")?.textContent].join(" ");
  const noRates=()=>expect(read()).not.toMatch(/per (?:million|10,000|100,000)/i);
  const rateControl=()=>[...host.querySelectorAll(".key-options label")].find(node=>node.firstElementChild?.textContent==="Rate")!.querySelector("select")!;
  expect(rateControl().value).toBe("none");
  expect(host.querySelector(".key-summary p")?.textContent).toBe("40 occurrences in Reports, 10 in the other texts.");
  expect(host.querySelector(".key-stage")?.textContent).toContain("Occurrences in both groups");
  const points=()=>[...host.querySelectorAll("circle[data-point-word]")].map(el=>[el.getAttribute("cx"),el.getAttribute("cy")]);
  const coordinates=points();
  const bars=()=>[...host.querySelectorAll(".key-detail .mark-text")].map(el=>el.getAttribute("cx"));
  const heights=bars();
  noRates();
  const n=asked("query_keyness_command").length;
  const control=rateControl();control.value="10000";control.dispatchEvent(new Event("change"));
  await settle();expect(points()).toEqual(coordinates);expect(bars()).toEqual(heights);expect(read()).toContain("per 10,000");
  expect(asked("query_keyness_command")).toHaveLength(n);
  click("Table");
  expect([...host.querySelectorAll("thead th")].filter(el=>el.textContent==="Occurrences")).toHaveLength(2);
  expect([...host.querySelectorAll("thead th")].filter(el=>el.textContent==="Per 10,000")).toHaveLength(2);
  control.value="none";control.dispatchEvent(new Event("change"));await settle();
  expect([...host.querySelectorAll("thead th")].filter(el=>el.textContent==="Per 10,000")).toHaveLength(0);
  noRates();
  click("Texts");await settle();
  expect(host.querySelector(".key-list-occurrences")?.textContent).toContain("40 / 10");
  noRates();
  click("Words");await settle();noRates();
  expect(host.querySelector(".key-caption")?.textContent).toContain("Size: its occurrences in proportion to the tokens of its side.");
  expect(host.querySelector(".key-subcorpora")?.textContent).toContain("Reports");
  expect(host.querySelector(".key-sub-bar rect.a")).not.toBeNull();
  expect(host.querySelector(".key-sub-bar .key-expected")).not.toBeNull();
});

it("gives a word absent from one group a place of its own, without an invented ratio",async()=>{
  const alone:KeynessRow={...row("yonder",90,9),b:{occurrences:0,texts:0,dp:null, randomDp: null},ratio:null,low:null,high:null};
  invoke.mockImplementationOnce(async()=>null).mockImplementationOnce(async()=>({...answer,rows:[alone,...answer.rows]}));
  open();await settle();
  expect(chosen()).toBe("yonder");
  const texts=()=>[...host.querySelectorAll(".key-stage text")].map(el=>el.textContent);
  expect(host.querySelectorAll(".key-strip")).toHaveLength(1);
  expect(texts()).toContain("only here");
  expect(texts()).not.toContain("100");
  expect(host.querySelector(".key-selected .key-interval")).toBeNull();
  expect(host.querySelector(".key-selected .mark-ring")).not.toBeNull();
  expect(host.querySelector(".key-side-host p")?.textContent).toBe("In 2,000 shuffles Reports never had all the occurrences of yonder.");
  expect(host.querySelector(".keyness-content > .key-caption")?.textContent).toContain("Only here: words absent from the other group, which have no ratio.");
});

it("marks the chosen word with a ring and gives its name the place of others",async()=>{
  open();await settle();
  expect(host.querySelectorAll(".key-stage .mark-ring")).toHaveLength(1);
  expect(host.querySelector(".mark-name")?.textContent).toBe("garden");
  expect([...host.querySelectorAll(".key-plot-host .key-name")].find(el=>el.textContent==="garden")?.getAttribute("visibility")).toBe("hidden");
  expect(host.querySelectorAll(".key-interval")).toHaveLength(1);
});

it("restores a question, view and chosen word by name, without repeating the same model",async()=>{
  page.restore({a:"Reports",b:"Letters",view:"table",word:"road"});
  open();await settle();
  expect(chosen()).toBe("road");
  expect(host.querySelector("table.key-table")).not.toBeNull();
  expect(asked("query_keyness_command").at(-1)?.[1].query.b.ids).toEqual([6,7,8,9,10,11]);
  const count=asked("query_keyness_command").length;
  page.restore({a:"Reports",b:"Letters",view:"words",word:"garden"});
  open();await settle();
  expect(chosen()).toBe("garden");
  expect(host.querySelector(".key-poster")).not.toBeNull();
  expect(asked("query_keyness_command")).toHaveLength(count);
  page.restore({a:"Reports",b:"Missing",view:"words",word:"road"});
  open();await settle();
  expect(chosen()).toBe("garden");
  expect(host.querySelector(".key-plot-host")?.textContent).toContain("Occurrences in both groups");
  expect(asked("query_keyness_command").at(-1)?.[1].query.b).toBeNull();
});

it("assigns an absent word from its actual occurrences, not its smoothed ratio",async()=>{
  const onlyA:KeynessRow={...row("rare",90,Math.log2(.04)),a:{occurrences:20,texts:5,dp:.9, randomDp: 0.1},
    b:{occurrences:0,texts:0,dp:null, randomDp: null},ratio:null,low:null,high:null};
  invoke.mockImplementationOnce(async()=>null).mockImplementationOnce(async()=>({...answer,a:{texts:6,contributingTexts: 6, tokens:100000},b:{texts:8,contributingTexts: 8, tokens:100},rows:[onlyA,...answer.rows]}));
  open();await settle();
  expect(chosen()).toBe("rare");
  expect(host.querySelector(".key-summary h2")?.classList.contains("a")).toBe(true);
  expect(host.querySelector(".key-summary p")?.textContent).toBe("20 occurrences in Reports, none in the other texts.");
  expect(host.querySelector(".key-side-host p")?.textContent).toContain("Reports never had all");
  expect(host.querySelector(".key-plot-host .key-axis.a")?.textContent).toBe("only here");
  expect(asked("search_concordance_command").at(-1)?.[1].query.selection.ids).toEqual([0]);
});

it("distinguishes the four observed relation states",()=>{
  const a={occurrences:20,texts:5,dp:.2, randomDp: 0.1},b={occurrences:20,texts:5,dp:.4, randomDp: 0.1},zero={occurrences:0,texts:0,dp:null, randomDp: null};
  expect(relation({...row("rare",80,-3),a,b:zero,ratio:null})).toEqual({kind:"only-a",side:"a"});
  expect(relation({...row("rare",80,3),a:zero,b,ratio:null})).toEqual({kind:"only-b",side:"b"});
  expect(relation({...row("equal",80,0),a,b,ratio:1})).toEqual({kind:"equal",side:"neutral"});
  expect(relation(row("finite",80,2))).toEqual({kind:"finite",side:"a"});
  expect(relation(row("finite",80,-2))).toEqual({kind:"finite",side:"b"});
});

it("keeps the test's key-word total and clamps the page after hiding words",async()=>{
  const rows=Array.from({length:41},(_,i)=>row(`word${i}`,100-i,2,i>0));
  invoke.mockImplementationOnce(async()=>null).mockImplementationOnce(async()=>({...answer,rows,wordsCompared:41,keyWords:41}));
  open();await settle();click("Table");click("Next");
  expect(host.querySelector(".key-pages span")?.textContent).toBe("2 of 2");
  open(WHOLE_CORPUS,groups,{...list,hideStopwords:true});await settle();
  expect(host.querySelector(".key-pages span")?.textContent).toBe("1 of 1");
  expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
  const tests=asked("query_keyness_command").length;
  click("Estimates");await settle();
  expect(host.querySelector(".keyness-content > .key-caption")?.textContent).toContain("41 key words among 41");
  expect(host.querySelector(".keyness-content > .key-caption")?.textContent).toContain("40 key words hidden");
  expect(asked("query_keyness_command")).toHaveLength(tests);
});

it("allows a failed comparison to be retried without changing its question",async()=>{
  invoke.mockImplementationOnce(async()=>null).mockImplementationOnce(async()=>{throw new Error("comparison failed");});
  open();await settle();
  expect(host.textContent).toContain("comparison failed");
  expect(asked("query_keyness_command")).toHaveLength(1);
  click("Try again");await settle();
  expect(asked("query_keyness_command")).toHaveLength(2);
  expect(chosen()).toBe("garden");
  expect(host.textContent).not.toContain("comparison failed");
  open();await settle();expect(asked("query_keyness_command")).toHaveLength(2);
});

it("distinguishes marked words from grey words and exposes the corrected p-value",async()=>{
  const neutral={...row("neutral",0,0),a:{occurrences:20,texts:5,dp:.2, randomDp: 0.1},b:{occurrences:20,texts:5,dp:.2, randomDp: 0.1},isKey:false,adjustedP:1};
  invoke.mockImplementationOnce(async()=>null).mockImplementationOnce(async()=>({...answer,rows:[...answer.rows,neutral],wordsCompared:4}));
  open();await settle();click("Method");
  expect(host.querySelector(".key-method")?.textContent).not.toContain("The words shown are below 1%");
  expect(host.querySelector(".key-method")?.textContent).toContain("adjusted p-value");
  expect([...host.querySelectorAll(".key-method annotation")].some(node=>node.textContent?.includes(String.raw`\ln L_1`))).toBe(true);
  click("Table");
  const all=[...host.querySelectorAll("label")].find(el=>el.textContent==="Show all words")!.querySelector("input")!;
  all.click();await settle();
  expect([...host.querySelectorAll("thead th")].map(th=>th.textContent)).toContain("Adjusted p-value");
  const neutralRow=host.querySelector('tr[data-key-row="neutral"]')!;
  expect(neutralRow.children[1].textContent).toBe("");
  expect(neutralRow.textContent).toContain("1.00");
});

it("announces and restores ratio and rate, including the defaults of old addresses",async()=>{
  open();await settle();
  const control=(label:string)=>[...host.querySelectorAll(".key-options label")].find(el=>el.firstElementChild?.textContent===label)!.querySelector("select")!;
  for(const [label,value] of [["Ratio","shrunken"],["Rate","100000"]]){
    control(label).value=value;control(label).dispatchEvent(new Event("change"));await settle();
  }
  expect(location.mock.calls.at(-1)?.[0]).toMatchObject({ratioKind:"shrunken",rate:"100000"});
  const address={a:"Reports",b:"Letters",view:"estimates",word:"road"} as const;
  page.restore({...address,ratioKind:"shrunken",rate:"10000"});open();await settle();
  expect(control("Ratio").value).toBe("shrunken");
  expect(control("Rate").value).toBe("10000");
  page.restore(address);open();await settle();
  expect(control("Ratio").value).toBe("observed");
  expect(control("Rate").value).toBe("none");
});

it("selects the genuinely nearest point and reaches grey words with the keyboard",async()=>{
  const near={...row("near",82,3),a:{occurrences:4000,texts:6,dp:.2, randomDp: 0.1},b:{occurrences:1000,texts:5,dp:.3, randomDp: 0.1}};
  const grey={...near,...row("grey",1,3.05),a:near.a,b:near.b,isKey:false,adjustedP:.8};
  invoke.mockImplementation(async(command:string,args:{query?:{word?:string}})=>{
    if(command==="query_keyness_command")return {...answer,wordsCompared:2,keyWords:1,rows:[near,grey]};
    if(command==="query_keyness_chance_command")return {bands:[],keyWordsByChance:[],shuffles:300};
    if(command==="query_keyness_word_command")return detail(args.query!.word!);
    if(command==="search_concordance_command")return {rows:[]};
    return null;
  });
  open();await settle();
  let plot=host.querySelector<SVGSVGElement>(".key-plot-host svg")!;
  const greyMark=plot.querySelector('circle[data-point-word="grey"]')!;
  const x=Number(greyMark.getAttribute("cx")),y=Number(greyMark.getAttribute("cy"));
  const nearMark=plot.querySelector('circle[data-point-word="near"]')!;
  expect(Math.hypot(x-Number(nearMark.getAttribute("cx")),y-Number(nearMark.getAttribute("cy")))).toBeLessThan(Math.sqrt(90));
  const [, ,width,height]=plot.getAttribute("viewBox")!.split(" ").map(Number);
  vi.spyOn(plot,"getBoundingClientRect").mockReturnValue({left:0,top:0,right:width,bottom:height,width,height,x:0,y:0,toJSON:()=>({})});
  plot.dispatchEvent(new MouseEvent("click",{clientX:x,clientY:y,bubbles:true}));await settle();
  expect(chosen()).toBe("grey");
  plot=host.querySelector<SVGSVGElement>(".key-plot-host svg")!;
  plot.dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true}));await settle();
  expect(chosen()).toBe("near");
  host.querySelector<SVGSVGElement>(".key-plot-host svg")!.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));await settle();
  expect(chosen()).toBe("grey");
});

it("marks both truncated tails without losing their values at either width",()=>{
  const wide={...row("wide",100,1),low:0.0001,high:10000,shrunken:0.5,shrunkenLow:-12,shrunkenHigh:12};
  const result={...answer,rows:[wide]};
  for(const width of [390,1440]){
    for(const kind of ["observed","shrunken"] as const){
      const plot=estimatePlot(result,[wide],null,kind,["Reports","Letters"],"none",width,500);
      highlight(plot,"wide");
      expect(plot.selected.querySelectorAll(".key-interval-continuation")).toHaveLength(2);
      expect(plot.selected.querySelector(".key-interval title")?.textContent).toContain(kind==="observed"?"0.0001 to 10000":"0.000244140625 to 4096");
      expect(plot.element.getAttribute("aria-label")?.toLowerCase()).toContain(kind);
      if(kind==="shrunken")expect(plot.element.getAttribute("aria-label")).not.toContain("chance");
    }
    const plot=wordsPlot(result,[wide],["Reports","Letters"],"none",width,600,width<760);
    highlight(plot,"wide");
    expect(plot.selected.querySelectorAll(".key-interval-continuation")).toHaveLength(2);
  }
});

it("asks for a single batch of text counts and no shuffles for the miniatures",async()=>{
  const many=Array.from({length:45},(_,i)=>row("word"+i,100-i,3));
  invoke.mockImplementation(async(command:string,args:{query?:{word?:string;words?:string[]}})=>{
    if(command==="query_keyness_command")return {...answer,wordsCompared:many.length,keyWords:many.length,rows:many};
    if(command==="query_keyness_chance_command")return {bands:[],keyWordsByChance:[],shuffles:300};
    if(command==="query_keyness_word_command")return detail(args.query!.word!);
    if(command==="query_keyness_previews_command")return {aTexts:6,bTexts:8,rows:args.query!.words!.map(word=>({word,a:[4,2],b:[1]}))};
    if(command==="search_concordance_command")return {rows:[]};
    return null;
  });
  open();await settle();const initial=asked("query_keyness_word_command").length;
  click("Texts");await settle();
  expect(asked("query_keyness_word_command")).toHaveLength(initial);
  expect(asked("query_keyness_previews_command")).toHaveLength(1);
  expect(asked("query_keyness_previews_command")[0]![1].query.words).toHaveLength(39);
  expect(host.querySelectorAll(".key-mini svg")).toHaveLength(40);
});

it("keeps the observed comparison and identifies the unavailable chance area",async()=>{
  invoke.mockImplementation(async(command:string,args:{query?:{word?:string}})=>{
    if(command==="query_keyness_command")return answer;
    if(command==="query_keyness_chance_command")throw new Error("Simulation exceeds the ratio memory limit.");
    if(command==="query_keyness_word_command")return detail(args.query!.word!);
    if(command==="search_concordance_command")return {rows:[]};
    return null;
  });
  open();await settle();
  expect(chosen()).toBe("garden");
  expect(host.querySelector(".key-plot-host")?.querySelectorAll("circle[data-point-word]")).toHaveLength(3);
  expect(host.querySelector(".key-band")).toBeNull();
  expect(host.querySelector(".keyness-content > .key-caption")?.textContent).toContain("Simulation exceeds the ratio memory limit.");
  expect(host.querySelector(".keyness-content > .key-caption")?.textContent).not.toContain("Grey area: 95%");
});

it("does not scan all fifty thousand point coordinates per pointer movement",()=>{
  const element=document.createElementNS("http://www.w3.org/2000/svg","svg");
  const selected=document.createElementNS("http://www.w3.org/2000/svg","g");
  element.append(selected);
  let reads=0;
  const points=Array.from({length:50000},(_,i)=>{
    const x=(i%250)*10,y=Math.floor(i/250)*10;
    return {row:{...row("point"+i,1,1),isKey:false},get x(){reads++;return x;},get y(){reads++;return y;},radius:2,key:false};
  });
  const plot={element,selected,points,names:[],drawing:{width:2500,height:2000,marks:[],points:[]}};
  vi.spyOn(element,"getBoundingClientRect").mockReturnValue({left:0,top:0,right:2500,bottom:2000,width:2500,height:2000,x:0,y:0,toJSON:()=>({})});
  let chosen:string|null=null;
  bindPlot(plot,()=>chosen,word=>{chosen=word;});
  reads=0;
  element.dispatchEvent(new MouseEvent("click",{clientX:500,clientY:500,bubbles:true}));
  expect(chosen).toBe("point12550");
  expect(reads).toBeLessThan(1000);
});

it("keeps a direction disagreement visible without marking it key",async()=>{
  const opposed={...row("opposed",90,1),directionDisagreement:true,isKey:false};
  invoke.mockImplementation(async(command:string,args:{query?:{word?:string}})=>{
    if(command==="query_keyness_command")return {...answer,wordsCompared:1,keyWords:0,rows:[opposed]};
    if(command==="query_keyness_chance_command")return {bands:[],keyWordsByChance:[],shuffles:300};
    if(command==="query_keyness_word_command")return {...detail(args.query!.word!),directionInfluence:{id:1,title:"Influential text",occurrences:30,tokens:100}};
    if(command==="search_concordance_command")return {rows:[]};
    return null;
  });
  open();await settle();click("Table");
  expect(host.querySelector("[data-key-row=opposed]")?.textContent).toContain("Directions disagree");
  expect(host.textContent).toContain("Removing Influential text resolves the disagreement.");
});

it("shows observed counts and ratios when the test is not available",async()=>{
  const untested={...answer,testAvailable:false,keyWords:0,rows:answer.rows.map(r=>({...r,isKey:false,adjustedP:null}))};
  invoke.mockImplementationOnce(async()=>null).mockImplementationOnce(async()=>untested);
  open();await settle();click("Table");
  expect(host.querySelectorAll("tbody tr")).toHaveLength(3);
  expect(host.textContent).toContain("Not tested");
  expect(host.querySelector(".key-legend")?.textContent).toContain("No marks: the groups have 6 and 8 texts with tokens.");
});

it("opens the first permitted pair in list order, preserving explicit questions",async()=>{
  const sized=[20,19,80,160].map((n,i)=>({name:`Group ${i}`,ids:Array.from({length:n},(_,j)=>i*200+j),tokens:(i+1)*100,path:String(i)}));
  open(WHOLE_CORPUS,sized,list,279);await settle();
  expect(asked("query_keyness_command").at(-1)?.[1].query).toMatchObject({a:{ids:sized[0].ids},b:{ids:sized[2].ids}});
  await choose("Compared with","rest");
  open(WHOLE_CORPUS,sized,list,279);await settle();
  expect(asked("query_keyness_command").at(-1)?.[1].query.b).toBeNull();
  page.restore({a:"Group 3",b:"Group 1",view:"words",word:"garden"});
  open(WHOLE_CORPUS,sized,list,279);await settle();
  expect(asked("query_keyness_command").at(-1)?.[1].query.b.ids).toEqual(sized[1].ids);
});

it("shows evidence in grey and no test claim when marks are unavailable",async()=>{
  const rows=answer.rows.map(r=>({...r,isKey:false,adjustedP:null}));
  invoke.mockImplementationOnce(async()=>null).mockImplementationOnce(async()=>({...answer,rows,keyWords:0,testAvailable:false,a:{texts:82,contributingTexts: 82, tokens:600},b:{texts:440,contributingTexts: 440, tokens:600}}));
  open();await settle();
  expect(host.querySelector(".key-legend")?.textContent).toContain("No marks: the groups have 82 and 440 texts with tokens.");
  expect(host.querySelector(".keyness-content > .key-caption")?.textContent).toContain("3 words compared.");
  expect(host.querySelector(".keyness-content > .key-caption")?.textContent).not.toContain("key words among");
  expect(host.querySelector(".keyness-content > .key-caption")?.textContent).not.toContain("from 20 to 160");
  click("Words");
  expect(host.querySelectorAll(".key-poster.neutral").length).toBeGreaterThan(0);
  expect(host.querySelectorAll(".key-poster.a,.key-poster.b")).toHaveLength(0);
  expect(host.querySelector(".keyness-content > .key-caption")?.textContent).toContain("None is marked.");
});
