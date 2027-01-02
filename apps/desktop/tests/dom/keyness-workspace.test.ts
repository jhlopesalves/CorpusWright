import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartsPage } from "../../src/features/analyse/keyness/parts-page";
import { differencePlot, intervalOf, timesOf } from "../../src/features/analyse/keyness/parts-figures";
import { KeynessScreen, type KeynessScreenState } from "../../src/features/analyse/keyness/workspace";
import { WHOLE_CORPUS } from "../../src/features/analyse/scope/choice";
import type { AnnotationScreenState } from "../../src/features/analyse/annotation/control";
import type { KeynessPartsResult, KeynessPartResult, KeynessResult, CorpusOverview } from "../../src/features/analyse/ipc";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../src/app/system-ipc", () => ({ invoke, listen: vi.fn() }));

const subcorpora = [
  { name: "Stories", ids: [0, 1, 2], tokens: 600, path: "stories" },
  { name: "Essays", ids: [3, 4, 5], tokens: 500, path: "essays" },
];
const side = { occurrences: 40, texts: 3, dp: 0.2, randomDp: 0.1 };
const word = (name: string, isKey: boolean) => ({
  word: name, fittedRateA: 0.04, fittedRateB: 0.02, directionDisagreement: false, a: side, b: side, evidence: 20, adjustedP: 0.001, isKey, isStopword: false, log2Ratio: 1, ratio: 2, low: 1.5, high: 3,
  shrunken: 1, shrunkenLow: 0.5, shrunkenHigh: 1.5,
});
const words: KeynessResult = { a: { texts: 3, contributingTexts: 3, tokens: 600 }, b: { texts: 3, contributingTexts: 3, tokens: 500 }, wordsCompared: 2, testAvailable: true, keyWords: 1, rows: [word("she", true), word("it", false)] };
const parts: KeynessPartsResult = {
  a: { texts: 3, contributingTexts: 3, tokens: 610, longestShare: 0.5 }, b: { texts: 3, contributingTexts: 3, tokens: 505, longestShare: 0.3 }, compared: 2, testAvailable: false,
  rows: [
    { upos: "PRON", a: 90, b: 40, expected: 48.3, difference: 41.7, ratio: 1.86, low: 1.4, high: 2.5, comparisonUnavailable:null,differenceLow: 25.7, differenceHigh: 54, adjustedP: 0.002, isKey: false },
    { upos: "INTJ", a: 4, b: 0, expected: 0, difference: 4, ratio: null, low: null, high: null, comparisonUnavailable:"The class is absent from one group.",differenceLow: null, differenceHigh: null, adjustedP: null, isKey: false },
    { upos: "NOUN", a: 120, b: 137, expected: 165.7, difference: -45.7, ratio: 0.72, low: 0.5, high: 1.04, comparisonUnavailable:null,differenceLow: -120, differenceHigh: 4.6, adjustedP: 0.08, isKey: false },
  ],
};
const texts = (first: number) => [0, 1, 2].map((place) => ({ id: first + place, title: `text ${first + place}.txt`, occurrences: place * 20, tokens: 100 + place * 100 }));
const part = (upos: KeynessPartResult["upos"]): KeynessPartResult => ({
  upos, a: texts(0), b: texts(3),
  more: [{ word: "she", a: 50, b: 5, expected: 6, difference: 44 }, { word: "it", a: 12, b: 5, expected: 6, difference: 6 }],
  fewer: [{ word: "we", a: 2, b: 20, expected: 24, difference: -22 }],
});

let root: HTMLElement;
let screen: KeynessScreen;
const search = vi.fn(), annotate = vi.fn(), location = vi.fn();
const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve)); };
const state = (annotation: AnnotationScreenState = { kind: "ready" } as AnnotationScreenState, groups = subcorpora): KeynessScreenState => ({
  overview: { documentCount: 6, totalTokens: 1100 } as CorpusOverview, config: createDefaultCleaningConfig(), stale: false, building: false, progress: null, notice: null,
  run: 1, build: { config: createDefaultCleaningConfig(), corpusVersion: 1, language: "en", ask: (question) => question() },
  scope: WHOLE_CORPUS, subcorpora: groups, annotation, languages: ["en"],
});
const button = (name: string) => {
  const found = [...root.querySelectorAll("button")].find((each) => each.textContent === name);
  if (!found) throw new Error(name);
  return found;
};
const asked = (command: string) => invoke.mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  invoke.mockReset().mockImplementation(async (command: string, args: { query: { upos: KeynessPartResult["upos"]; word: string } }) => {
    switch (command) {
      case "query_keyness_command": return words;
      case "query_keyness_chance_command": return { bands: [], keyWordsByChance: [0], shuffles: 300 };
      case "query_keyness_word_command": return { word: args.query.word, a: texts(0), b: texts(3), subcorpora: [], directionInfluence:null, shuffle: { counts: [1, 2, 1], noneInA: 0, allInA: 0, log2Extent: 3, observed: 1, atLeastAsLarge: 0, shuffles: 2000 } };
      case "query_keyness_parts_command": return parts;
      case "query_keyness_part_command": return part(args.query.upos);
      case "search_concordance_command": return { rows: [] };
      default: return null;
    }
  });
  search.mockClear(); annotate.mockClear(); location.mockClear();
  document.body.innerHTML = '<section class="corpus-view keyness-view"></section>';
  root = document.body.firstElementChild as HTMLElement;
  screen = new KeynessScreen(root, { build: vi.fn(), search, annotate, location });
});
afterEach(() => screen.reset());

describe("Keyness", () => {
  it("compares the parts of speech of the same two groups", async () => {
    screen.render(state()); await settle();
    expect(asked("query_keyness_parts_command")).toHaveLength(0);
    button("Key parts of speech").click(); await settle();
    expect(asked("query_keyness_parts_command").at(-1)![1].query).toEqual({ a: { allDocuments: false, ids: [0, 1, 2], excludedIds: [] }, b: null });
    expect([...root.querySelectorAll(".part-name")].map((name) => name.textContent)).toEqual(["Pronoun", "Interjection", "Noun"]);
    expect([...root.querySelectorAll(".part-count")].map((count) => count.textContent)).toEqual(["+42", "+4", "−46"]);
    // The unavailable marking decision must not be styled as a negative decision.
    expect(root.querySelectorAll(".part-row.is-pale")).toHaveLength(0);
    expect(root.querySelector(".parts-page > .key-caption")!.textContent).toContain("Marks unavailable pending validation.");
    expect(root.querySelectorAll(".part-interval")).toHaveLength(2);
    expect(root.querySelector(".part-detail")!.textContent).toContain("90 occurrences in Stories, 48 expected at the rate of the other texts.");
    expect(root.querySelector(".part-detail")!.textContent).toContain("The rate in Stories is 1.86 times the rate in the other texts. 95% interval: 1.40 to 2.50.");
    expect(root.querySelector(".key-side-host")!.textContent).toContain("One text has 50% of the annotated parts in Stories.");
  });

  it("does not claim a difference whose interval includes 1", async () => {
    screen.render(state()); button("Key parts of speech").click(); await settle();
    root.querySelector<SVGElement>('[data-part="NOUN"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })); await settle();
    const summary = root.querySelector(".part-detail .key-summary")!.textContent!;
    expect(summary).toContain("Ratio: 1.39. 95% interval: 0.96 to 2.00. It includes 1.");
    expect(summary).not.toContain("more frequent");
    expect(location.mock.calls.at(-1)![1].part).toBe("NOUN");
  });

  it("marks the key words among the words of a part and opens them", async () => {
    screen.render(state()); button("Key parts of speech").click(); await settle();
    const bars = [...root.querySelectorAll(".part-word-bar")].map((bar) => bar.classList.contains("is-pale"));
    expect(bars).toEqual([false, true, true]);
    root.querySelectorAll<HTMLButtonElement>(".part-word")[2].click();
    expect(search).toHaveBeenCalledWith("we", false);
    root.querySelectorAll<HTMLButtonElement>(".part-word")[0].click(); await settle();
    expect(root.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe("Key words");
    expect(root.querySelector(".key-summary h2")!.textContent).toBe("she");
  });

  it("asks for the annotation, and compares when it is ready", async () => {
    screen.render(state({ kind: "missing" } as AnnotationScreenState)); button("Key parts of speech").click(); await settle();
    expect(root.textContent).toContain("Corpus not annotated");
    expect(asked("query_keyness_parts_command")).toHaveLength(0);
    button("Annotate corpus").click(); expect(annotate).toHaveBeenCalled();
    screen.render(state()); await settle();
    expect(root.querySelectorAll(".part-row")).toHaveLength(3);
  });

  it("says where subcorpora come from when there are none", async () => {
    screen.render(state(undefined, [])); await settle();
    expect(root.textContent).toContain("They come from the first folder below the path shared by all texts.");
    expect(asked("query_keyness_command")).toHaveLength(0);
  });
});

it("draws the same ratio and interval coordinates regardless of marking availability",()=>{
  const sample = {...parts,rows:[
    {...parts.rows[0],ratio:3.8,low:3.6,high:4,isKey:true},
    {...parts.rows[2],ratio:0.08,low:0.03,high:0.15,isKey:false},
    {...parts.rows[1],ratio:150,low:120,high:200,isKey:false},
  ]};
  const geometry=(result:KeynessPartsResult)=>{
    const plot=differencePlot(result,["A","B"],1000,1);
    return [...plot.rows.values()].map(group=>{
      const line=group.querySelector(".key-interval")!, point=group.querySelector(".part-estimate")!;
      return [Number(line.getAttribute("x1")),Number(point.getAttribute("cx")),Number(line.getAttribute("x2"))];
    });
  };
  const available=geometry({...sample,testAvailable:true});
  const withheld=geometry({...sample,testAvailable:false,rows:sample.rows.map(row=>({...row,isKey:false}))});
  expect(withheld).toEqual(available);
  for(const [low,point,high] of withheld){
    expect(low).toBeLessThan(point);
    expect(point).toBeLessThan(high);
    expect(low).toBeGreaterThan(0);
    expect(high).toBeLessThan(1000);
  }
});

it("centres the zero line and draws no directional bar when every rate is equal",()=>{
  const result={...parts,rows:[{...parts.rows[0],a:29,b:29,expected:29,difference:0,ratio:1,low:null,high:null,comparisonUnavailable:null,differenceLow:null,differenceHigh:null}]};
  for(const width of [360,900]){
    const plot=differencePlot(result,["A","B"],width,1);
    expect(plot.element.querySelectorAll("[data-bar]")).toHaveLength(0);
    expect(plot.element.querySelector(".part-estimate.a,.part-estimate.b")).toBeNull();
    expect(plot.element.querySelector("title")?.textContent).toContain("ratio of first to second: 1.00");
    if(width===900) expect(plot.element.querySelectorAll(".key-axis")).toSatisfy((nodes:NodeListOf<Element>)=>Array.from(nodes).some(n=>n.textContent==="0.5"));
  }
});

it("announces the replacement class and supports keyboard selection after the comparison changes",async()=>{
 const page=new PartsPage(state().build,()=>{},()=>null,()=>{});
 root.append(page.element);
 const select=(ids:number[])=>({allDocuments:false,ids,excludedIds:[]});
 page.show({names:["A","B"],query:{a:select([0,1,2]),b:null}});
 await settle();
 const plot=()=>page.element.querySelector("svg.parts-plot")!;
 expect(plot().querySelector('[aria-selected="true"]')?.getAttribute("data-part")).toBe("PRON");
 plot().dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}));
 await settle();
 expect(page.chosen).toBe("INTJ");
 expect(page.element.querySelector(".corpus-announcer")?.textContent).toBe("Interjection");
 invoke.mockImplementationOnce(async()=>({...parts,rows:[parts.rows[2],parts.rows[0]]}));
 page.show({names:["C","B"],query:{a:select([1,2,3]),b:null}});
 await settle();
 expect(page.chosen).toBe("NOUN");
 expect(page.element.querySelector(".corpus-announcer")?.textContent).toBe("Noun");
 expect(plot().querySelector('[aria-selected="true"]')?.getAttribute("data-part")).toBe("NOUN");
 plot().dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}));
 await settle();
 expect(page.chosen).toBe("PRON");
});


it("rounds near-equal part-of-speech ratios without losing their direction",()=>{
  const row={...parts.rows[0],ratio:1.0006382882463154,low:0.9993617117536846,high:1.000849284312,difference:0.1};
  expect(timesOf(row)).toBe("1.0006");
  expect(intervalOf(row)).toBe("0.9994 to 1.0008");
  const reversed={...row,ratio:1/row.ratio,difference:-0.1,low:1/row.high,high:1/row.low};
  expect(timesOf(reversed)).toBe("1.0006");
  expect(intervalOf(reversed)).toBe("0.9994 to 1.0008");
  const title=differencePlot({...parts,rows:[row]},["A","B"],900,1).element.querySelector("title")?.textContent;
  expect(title).toContain("ratio of first to second: 1.0006; ratio interval: 0.9994 to 1.0008");
  expect(title).not.toContain(String(row.ratio));
  expect(timesOf({...row,ratio:1})).toBe("1.00");
  expect(Number(timesOf({...row,ratio:1+Number.EPSILON}))).toBeGreaterThan(1);
  expect(intervalOf({...row,low:1-Number.EPSILON,high:1+Number.EPSILON})).toBe("0.9999999999999998 to 1.0000000000000002");
  expect(timesOf({...row,ratio:1.000049284312})).toBe("1.00005");
});
