/** The figures of Key words. All measures are supplied by the analysis core. */
import type { KeynessRow } from "../../../generated/KeynessRow";
import type { KeynessShuffleResult } from "../../../generated/KeynessShuffleResult";
import type { KeynessTextCount } from "../../../generated/KeynessTextCount";
import type { KeynessChanceResult, KeynessResult } from "../ipc";
import { fileName, spread, whole } from "../corpus/format";
import { chosenMark, WORD_RADIUS, wordMark, wordsBeside } from "../marks";
import { svg } from "../corpus/markup";
import type { Drawing } from "../corpus/figures";
import type { TextGroup } from "../search/dispersion-figure";

export type KeynessView = "estimates" | "texts" | "table" | "words";
export type RatioKind = "observed" | "shrunken";
export type RateChoice = "none" | "10000" | "100000" | "1000000";
export const RATE_CHOICES: ReadonlyArray<readonly [RateChoice,string]> = [
  ["none","none"],["10000","per 10,000"],["100000","per 100,000"],["1000000","per million"],
];
export const rateLabel=(choice:RateChoice):string=>RATE_CHOICES.find(([id])=>id===choice)![1];
export const proportional=(count:number,tokens:number,base:number):number=>tokens>0?count/tokens*base:0;
export const optionalRate=(count:number,tokens:number,choice:RateChoice):string=>
  choice==="none"?"":` (${rate(proportional(count,tokens,Number(choice)))} ${rateLabel(choice)})`;
export const rate = (v: number): string => v === 0 ? "0" : v < 10 ? v.toFixed(1) : whole(v);
export const times = (v: number): string => rate(2 ** Math.abs(v));
type Relation =
  | { kind: "only-a"; side: "a" }
  | { kind: "only-b"; side: "b" }
  | { kind: "equal"; side: "neutral" }
  | { kind: "finite"; side: "a" | "b" };

/** Direction of the observed counts and rates, never the smoothed absent-side ratio. */
export function relation(row: KeynessRow): Relation {
  if (row.a.occurrences > 0 && row.b.occurrences === 0) return {kind:"only-a",side:"a"};
  if (row.b.occurrences > 0 && row.a.occurrences === 0) return {kind:"only-b",side:"b"};
  if (row.ratio === 1 || row.ratio === null) return {kind:"equal",side:"neutral"};
  return {kind:"finite",side:row.ratio > 1 ? "a" : "b"};
}
export const absent = (row: KeynessRow): boolean => {
  const kind=relation(row).kind;
  return kind==="only-a" || kind==="only-b";
};
export const side = (row: KeynessRow): "a" | "b" | "neutral" => relation(row).side;
export const interval = (row: KeynessRow): string => {
  if (row.low === null || row.high === null) return "Not available";
  const bound=(value:number)=>value>0&&value<.1?String(Number(value.toPrecision(6))):rate(value);
  return side(row) !== "b" ? `${bound(row.low)} to ${bound(row.high)}` : `${bound(1 / row.high)} to ${bound(1 / row.low)}`;
};
export const ratio = (row: KeynessRow): string => absent(row) ? "only here" : times(row.log2Ratio);
export const CAPTIONS = {
  estimates: "Colour: key words. Grey: the other words compared.",
  texts: "Share of texts containing each word, by group. Grey identifies words without a mark.",
  table: "Evidence: twice the difference of the log likelihoods of the negative binomial model. DP: Gries's deviation of proportions among the texts of each group, with the mean under random placement in parentheses. Shrunken: the ratio pulled towards 1 in proportion to its uncertainty.",
  words: "Place: how many times more frequent the word is on its side; the line in the middle is the same rate. Size: its occurrences in proportion to the tokens of its side.",
};
export interface Point { row: KeynessRow; x: number; y: number; radius: number; key: boolean }
/** A word written beside its point, with the room that it takes. */
interface Name { word: string; box: number[]; node: SVGElement }
export interface KeyPlot { drawing: Drawing; points: Point[]; names: Name[]; selected: SVGGElement; element: SVGSVGElement; interval?: (point: Point) => SVGElement | null; reference?: [number, number] }

type Labels = readonly [string, string];
/** The texts outside the first group have a description and not a name. */
const inSentence = (name: string): string => name === "The other texts" ? "the other texts" : name;
const line = (x1: number, y1: number, x2: number, y2: number, cls = "key-grid"): SVGElement =>
  svg("line", { x1, y1, x2, y2, class: cls });
/** A truncated interval keeps its full range in text and points out of the plot. */
function clippedInterval(
  low: number, high: number, position: (logRatio:number)=>number, min:number, max:number,
  fixed:number, vertical:boolean, direction:string, description:string,
): SVGElement {
  const clamp=(value:number)=>Math.max(min,Math.min(max,value));
  const bounds=[position(low),position(high)],ends=bounds.map(clamp);
  const coords=(value:number,offset=0):[number,number]=>vertical?[fixed+offset,value]:[value,fixed+offset];
  const [x1,y1]=coords(ends[0]),[x2,y2]=coords(ends[1]);
  const group=svg("g",{class:`key-interval ${direction}`,"data-y1":y1,"data-y2":y2,role:"img","aria-label":description},
    svg("title",{},description),line(x1,y1,x2,y2,"key-interval-line"));
  bounds.forEach((value,index)=>{
    const end=ends[index];
    if(value===end)return;
    const inside=end+(value<min?6:-6);
    const [ax,ay]=coords(inside,-4),[bx,by]=coords(end),[cx,cy]=coords(inside,4);
    group.append(svg("path",{class:"key-interval-continuation",d:`M${ax} ${ay} L${bx} ${by} L${cx} ${cy}`,fill:"none"}));
  });
  return group;
}
const label = (x: number, y: number, text: string, anchor = "middle", cls = "key-axis"): SVGElement =>
  svg("text", { x, y, "text-anchor": anchor, class: cls }, text);
const measure = (word: string, size: number): number => {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return word.length * size * .55;
  ctx.font = `${size}px ${getComputedStyle(document.documentElement).getPropertyValue("--cw-font-reading")}`;
  return ctx.measureText(word).width;
};
/** The size of the text that the reader has chosen in Settings. */
export const textScale = (): number => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cw-font-scale")) || 1;
const shortened = (text: string, width: number): string => {
  let result = text;
  while (result.length > 1 && measure(result, 13) > width) result = result.slice(0, -2) + "…";
  return result;
};
function frame(width: number, height: number, marks: SVGElement[], points: Point[], name: string): KeyPlot {
  const selected = svg("g", { class: "key-selected" });
  const element = svg("svg", { class: "key-plot corpus-plot", viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": name, tabindex: 0 },
    ...marks, selected);
  return { element, drawing: { width, height, marks, points: [] }, points, names: [], selected };
}
const pointTitle=(row:KeynessRow,result:KeynessResult,groups:Labels,choice:RateChoice):string=>
  `${row.word}: ${whole(row.a.occurrences)} occurrences in ${groups[0]}, ${whole(result.a.tokens)} tokens${optionalRate(row.a.occurrences,result.a.tokens,choice)}; ${whole(row.b.occurrences)} occurrences in ${inSentence(groups[1])}, ${whole(result.b.tokens)} tokens${optionalRate(row.b.occurrences,result.b.tokens,choice)}${row.directionDisagreement?"; fitted and observed directions disagree":""}`;
function dots(points: Point[], marks: SVGElement[], result:KeynessResult, groups:Labels, choice:RateChoice): void {
  const rows = [...points].sort((a, b) => Number(a.key) - Number(b.key) || b.radius - a.radius);
  for (const p of rows) {
    const mark = wordMark(p.x, p.y, !p.key, p.radius, p.key ? side(p.row) : "neutral");
    mark.setAttribute("data-point-word", p.row.word);
    if(p.row.directionDisagreement){
      mark.setAttribute("data-direction-disagreement","true");

    }
    mark.append(svg("title",{},pointTitle(p.row,result,groups,choice)));
    marks.push(mark);
  }
}
/** Where a name can stand beside its point: to the sides first, then above and below. */
const BESIDE: ReadonlyArray<readonly [dx: number, dy: number, anchor: "start" | "end" | "middle"]> = [
  [6, 5, "start"], [-6, 5, "end"], [4, -7, "start"], [-4, -7, "end"], [4, 17, "start"], [-4, 17, "end"], [0, -9, "middle"], [0, 20, "middle"],
];
/** The words with most evidence, each written where it covers fewest of the other key words. */
function names(points: Point[], marks: SVGElement[], left: number, right: number, top: number, bottom: number, size: number): Name[] {
  const written: Name[] = [];
  const wide = right - left > 500, room = wide ? 16 : 8, covered = wide ? 1 : 2;
  const keys = points.filter(p => p.key);
  const best = (s: "a" | "b") => keys.filter(p => side(p.row) === s).slice(0, 140);
  const ordered = [best("a"), best("b")], counts = [0, 0];
  for (let i = 0; i < 140; i++) for (let s = 0; s < 2; s++) {
    const p = ordered[s][i];
    if (!p || counts[s] >= room) continue;
    const w = measure(p.row.word, size);
    let chosen: { over: number; x: number; y: number; anchor: string; box: number[] } | null = null;
    for (const [dx, dy, anchor] of BESIDE) {
      const x = p.x + dx + Math.sign(dx) * (p.radius - 1), y = p.y + dy + Math.sign(dy - 5) * Math.max(0, p.radius - 3);
      const from = anchor === "end" ? x - w : anchor === "middle" ? x - w / 2 : x;
      const box = [from - 2, y - size * .72, from + w + 2, y + size * .24];
      if (box[0] < left || box[2] > right || box[1] < top || box[3] > bottom ||
          written.some(({ box: b }) => box[0] - 5 < b[2] && box[2] + 5 > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      const over = keys.reduce((n, q) => n + Number(q !== p && q.x > box[0] - 2 && q.x < box[2] + 2 && q.y > box[1] + 1 && q.y < box[3] - 1), 0);
      if (over <= covered && (!chosen || over < chosen.over)) chosen = { over, x, y, anchor, box };
    }
    if (!chosen) continue;
    const node = label(chosen.x, chosen.y, p.row.word, chosen.anchor, "key-name");
    written.push({ word: p.row.word, box: chosen.box, node }); counts[s]++; marks.push(node);
  }
  return written;
}
/** Words with few occurrences fill whole columns. They are spread within their own column, as in the map of the corpus. */
const COLUMN_BELOW = 60;
export function estimatePlot(result: KeynessResult, rows: KeynessRow[], chance: KeynessChanceResult | null, kind: RatioKind,
  groups: Labels, choice:RateChoice, width: number, height: number): KeyPlot {
  if(kind==="shrunken")rows=rows.filter(row=>row.shrunken!==null);
  const narrow = width < 520, left = 54, right = width - 14, top = 30, under = choice === "none" ? 46 : 61,
    // The room for a rate is always kept, so that adding one moves no point.
    bottom = height - 61 - (narrow ? 24 : 6), deep = narrow ? 38 : 46;
  const totalTokens=result.a.tokens+result.b.tokens;
  const countOf = (r: KeynessRow) => r.a.occurrences + r.b.occurrences;
  const valueOf = (r: KeynessRow) => kind === "observed" ? r.log2Ratio : r.shrunken!;
  // A word absent from one group has no ratio, and stands in a strip of its own.
  const apart = (r: KeynessRow) => kind === "observed" && absent(r);
  const strips = { a: rows.some(r => apart(r) && side(r) === "a"), b: rows.some(r => apart(r) && side(r) === "b") };
  const upper = top + (strips.a ? deep + 14 : 0), lower = bottom - (strips.b ? deep + 14 : 0);
  const rmin = (rows.length ? rows.reduce((low,row)=>Math.min(low,countOf(row)),Infinity) : 4) * .88;
  const rmax = (rows.length ? rows.reduce((high,row)=>Math.max(high,countOf(row)),0) : 5) * 1.15;
  const [lo, hi] = rows.reduce(([low, high], row) => apart(row) ? [low, high] : [Math.min(low, valueOf(row)), Math.max(high, valueOf(row))], [-3.2, 3.2])
    .map((v, i) => v + (i ? .35 : -.35));
  const x = (v: number) => left + Math.log(Math.max(rmin, v) / rmin) / Math.log(rmax / rmin) * (right - left);
  const y = (v: number) => upper + (hi - v) / (hi - lo) * (lower - upper);
  const clampY = (v: number) => Math.max(upper, Math.min(lower, y(v)));
  const marks: SVGElement[] = [];
  for (const s of ["a", "b"] as const) if (strips[s]) {
    const from = s === "a" ? top : bottom - deep;
    marks.push(svg("rect", { class: "key-strip", x: left, y: from, width: right - left, height: deep }),
      label(right - 10, from + deep / 2 + 4.5, "only here", "end", `key-axis ${s}`));
  }
  if (chance && kind === "observed" && chance.bands.length) {
    for (const key of ["q99", "q95"] as const) {
      const band = chance.bands, values = band.map(b => [Math.min(right, x(b.rate*totalTokens/1e6)), clampY(b[key])]);
      const lowerEdge = [...band].reverse().map(b => [Math.min(right, x(b.rate*totalTokens/1e6)), clampY(-b[key])]);
      const coords = [[left, values[0][1]], ...values, [right, values.at(-1)![1]], [right, lowerEdge[0][1]], ...lowerEdge, [left, lowerEdge.at(-1)![1]]];
      marks.push(svg("polygon", { class: "key-band", points: coords.map(p => p.map(v => v.toFixed(2)).join(",")).join(" ") }));
    }
  }
  for (const n of [1, 2, 10, 100, 1000, 10000]) for (const s of n === 1 ? [1] : [1, -1]) {
    const yy = y(s * Math.log2(n));
    if (yy < upper + 5 || yy > lower - 5) continue;
    marks.push(line(left, yy, right, yy, n === 1 ? "key-zero" : "key-grid"), label(left - 9, yy + 4.5, whole(n), "end"));
  }
  for (const n of [1, 10, 100, 1000, 10000, 100000, 1000000]) if (n >= rmin && n <= rmax) {
    marks.push(line(x(n), upper, x(n), lower), label(x(n), bottom + 21, whole(n)));
    if(choice!=="none")marks.push(label(x(n),bottom+37,`(${rate(proportional(n,totalTokens,Number(choice)))})`));
  }
  const last = bottom + under;
  marks.push(label(left, 16, shortened(`Times more frequent in ${groups[0]}`, right-left), "start", "key-axis a"),
    label(left, last, shortened(`Times more frequent in ${inSentence(groups[1])}`, right-left), "start", "key-axis b"),
    label(right, narrow ? last + 18 : last, choice==="none"?"Occurrences in both groups":`Occurrences in both groups (${rateLabel(choice)})`,"end"));
  const placeOf = (row: KeynessRow) => {
    const count = countOf(row), at = x(count);
    return count >= COLUMN_BELOW ? at : at + (spread(row.word) - .5) * (x(count + 1) - at) * .9;
  };
  const points = rows.map(row => ({ row, x: placeOf(row), y: apart(row) ? 0 : clampY(valueOf(row)), radius: WORD_RADIUS[row.isKey ? "strong" : "pale"], key: row.isKey }));
  for (const s of ["a", "b"] as const) {
    const middle = s === "a" ? top + deep / 2 : bottom - deep / 2, room = deep / 2 - 3;
    const mine = points.filter(p => apart(p.row) && side(p.row) === s), keys = mine.filter(p => p.key);
    const offsets = wordsBeside(keys.map(p => ({ x: p.x, radius: p.radius + .3, name: p.row.word })), room);
    keys.forEach((p, index) => { p.y = middle + offsets[index]; });
    for (const p of mine) if (!p.key) p.y = middle + (spread(p.row.word) - .5) * 2 * (room - p.radius);
  }
  dots(points,marks,result,groups,choice);
  const written = names(points, marks, left, right + (narrow ? 2 : 12), top, bottom, 17);
  const plot=frame(width, height, marks, points, kind==="observed"?"Observed ratio of each word by its occurrences, over the ratios that chance gives":"Shrunken ratio of each word by its occurrences");
  plot.names = written;
  plot.interval=(p: Point): SVGElement | null => {
    const row = p.row;
    if (kind === "observed" ? row.low === null || row.high === null :
      row.shrunkenLow===null || row.shrunkenHigh===null) return null;
    const low = kind === "observed" ? Math.log2(row.low!) : row.shrunkenLow!, high = kind === "observed" ? Math.log2(row.high!) : row.shrunkenHigh!;
    return clippedInterval(low,high,y,upper,lower,p.x,true,side(row),`${kind==="observed"?"Observed":"Normal approximation to the posterior"} interval: ${kind==="observed"?row.low:2**low} to ${kind==="observed"?row.high:2**high} (${groups[0]} / ${groups[1]})`);
  };
  return plot;
}
export function textsPlot(result: KeynessResult, rows: KeynessRow[], groups: Labels, choice:RateChoice, width: number, height: number): KeyPlot {
  const left = 46, right = width - 14, top = 36, bottom = height - 52, w = right - left, h = bottom - top;
  const marks: SVGElement[] = [];
  for (let n = 0; n <= 100; n += 25) {
    const x = left + w * n / 100, y = bottom - h * n / 100;
    marks.push(line(x, top, x, bottom), line(left, y, right, y), label(n === 100 ? right + 6 : x,bottom+19,`${n}%`,n === 100 ? "end" : "middle"), label(left-6,y+4,`${n}%`,"end"));
  }
  marks.push(line(left, bottom, right, top, "key-diagonal"),
    label(left, 18, shortened(`${groups[0]}: share of the texts`, w), "start", "key-axis a"),
    label(right, height - 8, shortened(`${groups[1]}: share of the texts`, w), "end", "key-axis b"));
  const points = rows.map(row => ({
    row, x: Math.max(left,Math.min(right,left+w*row.b.texts/result.b.texts+(spread(row.word)-.5)*Math.min(10,w/result.b.texts*.85))),
    y:Math.max(top,Math.min(bottom,bottom-h*row.a.texts/result.a.texts+(spread(row.word+"a")-.5)*Math.min(10,h/result.a.texts*.85))),
    radius:WORD_RADIUS[row.isKey?"strong":"pale"],key:row.isKey,
  }));
  dots(points,marks,result,groups,choice);
  const written = names(points, marks, left, right, top - 6, bottom, 17);
  const plot=frame(width, height, marks, points, "Words by the share of texts that contain them in each group");plot.names=written;plot.reference=[left,bottom];return plot;
}

/** Poster layout preserves the log-ratio coordinate; displacement is only perpendicular to it. */
export function wordsPlot(result:KeynessResult, rows: KeynessRow[], groups: Labels, choice:RateChoice, width: number, height: number, tall: boolean): KeyPlot {
  const keys = rows.filter(r => r.isKey);
  const candidates = keys.length ? keys : [...rows].sort((a,b)=>b.evidence-a.evidence);
  const chosen = [candidates.filter(r => side(r) !== "b").slice(0, tall ? 70 : 170), candidates.filter(r => side(r) === "b").slice(0, tall ? 70 : 170)] as const;
  const extents = chosen.map(group => Math.max(Math.log2(6), ...group.filter(r => !absent(r)).map(r => Math.abs(r.log2Ratio))) * 1.05);
  const room = tall ? 58 : Math.min(126, width * .1), axis = tall ? height : width;
  const edges = chosen.map(g => g.some(absent) ? room : 18);
  const step = (axis - edges[0] - edges[1] - 44) / (extents[0] + extents[1]);
  const mid = 22 + edges[0] + extents[0] * step;
  const marks: SVGElement[] = [], points: Point[] = [], seen: number[][] = [];
  const axisLine = (p: number, cls: string) => tall ? line(0,p,width,p,cls) : line(p,6,p,height-34,cls);
  marks.push(axisLine(mid,"key-zero"),
    tall?label(3,14,shortened(groups[0],width*.72),"start","key-axis a"):label(4,14,shortened(groups[0],width*.45),"start","key-axis a"),
    tall?label(3,height-5,shortened(groups[1],width*.72),"start","key-axis b"):label(width-4,14,shortened(groups[1],width*.45),"end","key-axis b"));
  for (const s of [0,1]) {
    const direction = s === 0 ? -1 : 1;
    let last = 0;
    for(const value of [2,3,10,30,100,300,1000,3000,10000]) {
      const delta = Math.log2(value)*step;
      if(delta>extents[s]*step || delta-last<(tall?26:46))continue;
      last=delta; const p=mid+direction*delta;
      marks.push(axisLine(p,"key-grid"),tall?label(width-4,p-5,whole(value),"end"):label(p,height-12,whole(value)));
    }
    if(chosen[s].some(absent)){
      const p=mid+direction*(extents[s]*step+2);
      marks.push(axisLine(p,"key-diagonal"),tall?label(width-4,s===0?14:height-8,"only here","end",`key-axis ${s===0?"a":"b"}`):label(p+direction*edges[s]*.5,height-12,"only here","middle",`key-axis ${s===0?"a":"b"}`));
    }
  }
  for(const row of chosen.flat().sort((a,b)=>b.evidence-a.evidence)){
    const s=side(row)==="b"?1:0, sign=s===0?-1:1;
    const pos=mid+sign*(absent(row)?extents[s]*step+edges[s]*.55:Math.abs(row.log2Ratio)*step);
    const size=Math.max(13,Math.min(tall?34:50,(tall?11:12)+(Math.log10(Math.max(proportional(row.a.occurrences,result.a.tokens,1e6),proportional(row.b.occurrences,result.b.tokens,1e6),8))-.9)*(tall?6.6:10.5)));
    const w=measure(row.word,size)+10,h=size*1.08, centre=tall?width/2:(height-34)/2;
    for(let n=0;n<400;n++){
      const off=Math.ceil(n/2)*(tall?5:3)*(n%2?1:-1),x=tall?centre+off:pos,y=tall?pos:centre+off;
      const rect=[x-w/2,y-h/2,x+w/2,y+h/2];
      if(rect[0]<4||rect[2]>width-4||rect[1]<22||rect[3]>height-(tall?22:38))continue;
      if(seen.some(b=>rect[0]<b[2]&&rect[2]>b[0]&&rect[1]<b[3]&&rect[3]>b[1]))continue;
      seen.push(rect); points.push({row,x,y,radius:Math.max(w,h)/2,key:row.isKey});
      const mark=svg("text",{class:`key-poster ${row.isKey?side(row):"neutral"}`,x,y:y+size*.3,"text-anchor":"middle","data-key-word":row.word},row.word,svg("title",{},pointTitle(row,result,groups,choice)));
      mark.style.setProperty("--cw-type-keyness-poster-size",`${size}px`);marks.push(mark);break;
    }
  }
  const plot=frame(width,height,marks,points,"Key words by ratio");
  plot.interval=point=>{
    const {low,high}=point.row;if(low===null||high===null)return null;
    const place=(logRatio:number)=>mid-logRatio*step;
    return clippedInterval(Math.log2(low),Math.log2(high),place,4,axis-4,tall?4:height-34,tall,side(point.row),`Observed interval: ${low} to ${high} (${groups[0]} / ${groups[1]})`);
  };return plot;
}

interface HighlightState { points:Map<string,Point>; poster:Map<string,Element>; word:string|null|undefined }
const highlights = new WeakMap<KeyPlot,HighlightState>();
function highlightState(plot:KeyPlot):HighlightState{
  let state=highlights.get(plot);
  if(!state){
    state={points:new Map(plot.points.map(point=>[point.row.word,point])),
      poster:new Map([...plot.element.querySelectorAll("[data-key-word]")].map(mark=>[mark.getAttribute("data-key-word")!,mark])),word:undefined};
    highlights.set(plot,state);
  }
  return state;
}
export function highlight(plot: KeyPlot, word: string | null): void {
  const state=highlightState(plot);
  if(state.word===word)return;
  if(state.word!==undefined&&state.word!==null)state.poster.get(state.word)?.classList.remove("is-chosen");
  if(word!==null)state.poster.get(word)?.classList.add("is-chosen");
  state.word=word;
  const point=word===null?undefined:state.points.get(word);
  plot.selected.replaceChildren();
  for(const {node} of plot.names)node.removeAttribute("visibility");
  if(!point)return;
  const {x,y,row,radius}=point;
  if(state.poster.size){
    const iv=plot.interval?.(point);if(iv){iv.classList.add("key-interval-chosen");plot.selected.append(iv);}
    return;
  }
  const size=25*textScale(),wide=measure(row.word,size),own=plot.names.find(({word:name})=>name===word);
  const ring=chosenMark(x,y,row.word,radius,plot.drawing.width,wide,own?.node.getAttribute("text-anchor")==="end");
  const before=ring[1].getAttribute("text-anchor")==="end",from=Number(ring[1].getAttribute("x"))-(before?wide:0);
  const iv=plot.interval?.(point);
  const taken=[[from-4,y-size*.65,from+wide+4,y+size*.5],[x-10,y-10,x+10,y+10]];
  if(iv){iv.classList.add("key-interval-chosen");plot.selected.append(iv);const ends=[Number(iv.getAttribute("data-y1")),Number(iv.getAttribute("data-y2"))];taken.push([x-3,Math.min(...ends),x+3,Math.max(...ends)]);}
  // The names in the way of the chosen one give it their place.
  for(const {word:other,box,node} of plot.names)if(other===word||taken.some(b=>box[0]<b[2]&&box[2]>b[0]&&box[1]<b[3]&&box[3]>b[1]))node.setAttribute("visibility","hidden");
  if(plot.reference)plot.selected.append(line(plot.reference[0],y,x,y,"key-guide"),line(x,y,x,plot.reference[1],"key-guide"));
  plot.selected.append(...ring);
}
export function bindPlot(plot: KeyPlot, current:()=>string|null, pick:(word:string)=>void):void{
  // A pointer cannot select a point outside its 26-unit radius. Index cells
  // once per drawing and consult only the adjacent cells, preserving original
  // point order to break exact distance ties.
  const reach=26,cell=(coordinate:number)=>Math.floor(coordinate/reach);
  const key=(x:number,y:number)=>`${x},${y}`;
  const grid=new Map<string,number[]>();
  plot.points.forEach((point,index)=>{
    const id=key(cell(point.x),cell(point.y)),bucket=grid.get(id)??[];
    bucket.push(index);grid.set(id,bucket);
  });
  const nearest=(e:PointerEvent)=>{
    const r=plot.element.getBoundingClientRect(),x=(e.clientX-r.left)*plot.drawing.width/r.width,y=(e.clientY-r.top)*plot.drawing.height/r.height;
    if(!Number.isFinite(x)||!Number.isFinite(y))return undefined;
    let best=-1,d=reach**2;
    for(let cx=cell(x-reach);cx<=cell(x+reach);cx++)for(let cy=cell(y-reach);cy<=cell(y+reach);cy++){
      for(const index of grid.get(key(cx,cy))??[]){
        const p=plot.points[index],score=(p.x-x)**2+(p.y-y)**2;
        if(score<d||(score===d&&best>=0&&index<best)){best=index;d=score;}
      }
    }
    return best<0?undefined:plot.points[best];
  };
  plot.element.addEventListener("pointermove",e=>{const p=nearest(e);highlight(plot,p?.row.word??current());});
  plot.element.addEventListener("pointerleave",()=>highlight(plot,current()));
  plot.element.addEventListener("click",e=>{
    const explicit=(e.target as Element).getAttribute("data-key-word");
    const p=nearest(e as PointerEvent);
    if(explicit)pick(explicit);else if(p)pick(p.row.word);
  });
  plot.element.addEventListener("keydown",e=>{
    if(!["ArrowRight","ArrowDown","ArrowLeft","ArrowUp","Home","End"].includes(e.key))return;
    const list=plot.points;if(!list.length)return;
    const index=list.findIndex(p=>p.row.word===current()), delta=["ArrowRight","ArrowDown"].includes(e.key)?1:-1;
    const next=e.key==="Home"?0:e.key==="End"?list.length-1:Math.min(list.length-1,Math.max(0,index+delta));
    e.preventDefault();pick(list[next].row.word);
  });
  highlight(plot,current());
}

/** Ratios of the shuffles. Those that leave a group without the word have no ratio and stand outside the scale. */
export function histogram(shuffle: KeynessShuffleResult, groups: Labels, row: KeynessRow, width: number): SVGSVGElement {
  const height=264,baseline=height-44,extent=shuffle.log2Extent,alone=absent(row),edge=alone||shuffle.noneInA+shuffle.allInA>0?56:0;
  const max=Math.max(1,...shuffle.counts,shuffle.noneInA,shuffle.allInA),w=(width-2*edge)/shuffle.counts.length,ends=[19,width-19] as const;
  const x=(value:number)=>edge+(width-2*edge)*(value+extent)/(2*extent),tall=(count:number)=>count/max*(baseline-26);
  const bar=(from:number,count:number):SVGElement=>svg("rect",{class:"key-shuffle",x:from,y:baseline-Math.max(tall(count),1.5),width:Math.max(.5,w-1),height:Math.max(tall(count),1.5)});
  const marks:SVGElement[]=shuffle.counts.flatMap((count,i)=>count?[bar(edge+i*w+.5,count)]:[]);
  for(const [place,count,name] of [[ends[0],shuffle.noneInA,"none"],[ends[1],shuffle.allInA,"all"]] as const)if(count)marks.push(bar(place-(w-1)/2,count),label(place,baseline+19,name));
  if(edge)marks.push(line(edge-8,20,edge-8,baseline),line(width-edge+8,20,width-edge+8,baseline));
  const ticks:SVGElement[]=[label(x(0),baseline+19,"1")];
  for(const sign of [-1,1]){let last=x(0);for(const n of [2,10,100,1000,10000]){
    const p=x(sign*Math.log2(n));if(p>edge+14&&p<width-edge-14&&Math.abs(p-last)>(n>=1000?50:34)){ticks.push(label(p,baseline+19,whole(n)));last=p;}
  }}
  const s=side(row),position=alone?ends[s==="a"?1:0]:x(shuffle.observed),before=position>width*.6,beside=position+(before?-9:9);
  return svg("svg",{class:"key-plot corpus-plot",viewBox:`0 0 ${width} ${height}`,role:"img","aria-label":"Ratios from 2,000 shuffles of the texts"},
    ...marks,line(0,baseline,width,baseline,"key-zero"),line(position,14,position,baseline,`key-observed ${s}`),
    svg("circle",{class:s,cx:position,cy:baseline,r:4.5}),
    label(beside,28,row.word,before?"end":"start","key-name"),
    ...(alone?[label(beside,47,"only here",before?"end":"start",`key-axis ${s}`)]:[]),
    ...ticks,label(0,height-4,shortened(groups[1],width/2-8),"start","key-axis b"),label(width,height-4,shortened(groups[0],width/2-8),"end","key-axis a"));
}
/** The occurrences in every text of the two groups, small enough for a list. Each bar is one text, from most to fewest. */
export function skyline(a: readonly KeynessTextCount[], b: readonly KeynessTextCount[]): SVGSVGElement {
  return skylineCounts(a.map(t=>t.occurrences).filter(n=>n>0),b.map(t=>t.occurrences).filter(n=>n>0),a.length,b.length);
}
/** Zero counts are implicit, but occupy their original share of each row. */
export function skylineCounts(a:readonly number[],b:readonly number[],aTexts:number,bTexts:number):SVGSVGElement{
  const width=160,height=42;
  const sorted=[a,b].map(g=>[...g].sort((p,q)=>q-p));
  const peak=sorted.map(g=>g[0]??0),max=Math.max(1,...peak),fraction=Math.max(.16,Math.min(.84,peak[0]/(peak[0]+peak[1]||1))),mid=height*fraction;
  const unit=Math.min(mid*max/(peak[0]||1e-9),(height-mid)*max/(peak[1]||1e-9),height);
  const marks=sorted.flatMap((g,s)=>g.map((count,i)=>{
    const h=count/max*unit,w=width/(s===0?aTexts:bTexts);
    return svg("rect",{class:`key-sky ${s===0?"a":"b"}`,x:i*w,y:s===0?mid-h:mid,width:Math.max(.3,w-(w>3?1:0)),height:h});
  }));
  return svg("svg",{class:"key-plot corpus-plot",viewBox:`0 0 ${width} ${height}`,"aria-hidden":"true"},...marks,line(0,mid,width,mid,"key-zero"));
}
/** The texts of the two groups, for the figure of Dispersion. */
export function textRows(a: readonly KeynessTextCount[], b: readonly KeynessTextCount[], groups: Labels): TextGroup[] {
  const total=[...a,...b].reduce((sum,t)=>sum+t.occurrences,0);
  return ([[a,"a"],[b,"b"]] as const).map(([texts,role],i)=>({
    name:groups[i],role,texts:texts.length,
    rates:texts.filter(t=>t.occurrences>0).map(t=>({id:t.id,title:fileName(t.title),subcorpus:groups[i],occurrences:t.occurrences,tokens:t.tokens,rate:t.occurrences/t.tokens,share:t.occurrences/total})),
  }));
}
