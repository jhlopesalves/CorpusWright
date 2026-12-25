/** The figures of Key words. All measures are supplied by the analysis core. */
import type { KeynessRow } from "../../../generated/KeynessRow";
import type { KeynessShuffleResult } from "../../../generated/KeynessShuffleResult";
import type { KeynessTextCount } from "../../../generated/KeynessTextCount";
import type { KeynessChanceResult, KeynessResult } from "../ipc";
import { fileName, spread, whole } from "../corpus/format";
import { svg } from "../corpus/markup";
import type { Drawing } from "../corpus/figures";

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
export const absent = (row: KeynessRow): boolean => row.ratio === null;
export const side = (row: KeynessRow): "a" | "b" => row.log2Ratio >= 0 ? "a" : "b";
export const interval = (row: KeynessRow): string => {
  if (row.low === null || row.high === null) return "";
  return side(row) === "a" ? `${rate(row.low)} to ${rate(row.high)}` : `${rate(1 / row.high)} to ${rate(1 / row.low)}`;
};
export const ratio = (row: KeynessRow): string => absent(row) ? "only here" : times(row.log2Ratio);
export const CAPTIONS = {
  estimates: "Stronger colour: the word is in more of the texts of its side. Ring: absent from one group, counted there as half an occurrence. Vertical lines: 95% intervals.",
  texts: "All the words compared, by the share of texts that contain them. Size: occurrences. In grey, words that do not separate the groups.",
  table: "Evidence: likelihood ratio of the negative binomial model. DP: Gries's deviation of proportions among the texts of each group. Shrunken: the ratio pulled towards 1 in proportion to its uncertainty.",
  words: "Place: how many times more frequent the word is on its side; the line in the middle is the same rate. Size: its occurrences in proportion to the tokens of its side.",
};
export interface Point { row: KeynessRow; x: number; y: number; radius: number; key: boolean }
export interface KeyPlot { drawing: Drawing; points: Point[]; selected: SVGGElement; element: SVGSVGElement; interval?: (point: Point) => SVGElement | null; reference?: [number, number] }

type Labels = readonly [string, string];
const line = (x1: number, y1: number, x2: number, y2: number, cls = "key-grid"): SVGElement =>
  svg("line", { x1, y1, x2, y2, class: cls });
const label = (x: number, y: number, text: string, anchor = "middle", cls = "key-axis"): SVGElement =>
  svg("text", { x, y, "text-anchor": anchor, class: cls }, text);
const measure = (word: string, size: number): number => {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return word.length * size * .55;
  ctx.font = `${size}px ${getComputedStyle(document.documentElement).getPropertyValue("--cw-font-reading")}`;
  return ctx.measureText(word).width;
};
const shortened = (text: string, width: number): string => {
  let result = text;
  while (result.length > 1 && measure(result, 13) > width) result = result.slice(0, -2) + "…";
  return result;
};
function frame(width: number, height: number, marks: SVGElement[], points: Point[], name: string): KeyPlot {
  const selected = svg("g", { class: "key-selected" });
  const element = svg("svg", { class: "key-plot corpus-plot", viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": name, tabindex: 0 },
    ...marks, selected);
  return { element, drawing: { width, height, marks, points: [] }, points, selected };
}
const pointTitle=(row:KeynessRow,result:KeynessResult,groups:Labels,choice:RateChoice):string=>
  `${row.word}: ${whole(row.a.occurrences)} occurrences in ${groups[0]}, ${whole(result.a.tokens)} tokens${optionalRate(row.a.occurrences,result.a.tokens,choice)}; ${whole(row.b.occurrences)} occurrences in ${groups[1]}, ${whole(result.b.tokens)} tokens${optionalRate(row.b.occurrences,result.b.tokens,choice)}`;
function dots(points: Point[], marks: SVGElement[], result:KeynessResult, groups:Labels, choice:RateChoice, observed: boolean): void {
  const rows = [...points].sort((a, b) => Number(a.key) - Number(b.key) || b.radius - a.radius);
  for (const p of rows) {
    const s = side(p.row), strength = p.row[s].texts / Math.max(1, result[s].texts);
    const opacity = p.key ? .16 + .74 * strength : .27;
    const ring = observed && absent(p.row) && p.key;
    marks.push(svg("circle", { class: `key-dot ${p.key ? s : "neutral"}`, "data-point-word":p.row.word, cx: p.x, cy: p.y, r: p.radius,
      "fill-opacity": ring ? 0 : opacity, "stroke-opacity": ring ? opacity : 0, "stroke-width": 1.4 },svg("title",{},pointTitle(p.row,result,groups,choice))));
  }
}
function names(points: Point[], marks: SVGElement[], left: number, right: number, top: number, bottom: number, size: number,
  intervals?: (point: Point) => SVGElement | null): void {
  const rects: number[][] = [];
  const room = right - left > 500 ? 17 : 8;
  const best = (s: "a" | "b") => points.filter(p => p.key && side(p.row) === s).slice(0, 120);
  const ordered = [best("a"), best("b")], counts = [0, 0];
  for (let i = 0; i < 120; i++) for (let s = 0; s < 2; s++) {
    const p = ordered[s][i];
    if (!p || counts[s] >= room) continue;
    const w = measure(p.row.word, size), gap = p.radius + 5;
    for (const sign of [1, -1]) {
      const x = p.x + sign * gap, lo = sign > 0 ? x : x - w, box = [lo - 2, p.y - size * .75, lo + w + 2, p.y + size * .45];
      if (box[0] < left || box[2] > right || box[1] < top || box[3] > bottom ||
          rects.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      rects.push(box); counts[s]++;
      const iv = intervals?.(p);
      if (iv) marks.push(iv);
      marks.push(label(x, p.y + size * .25, p.row.word, sign > 0 ? "start" : "end", `key-name ${side(p.row)}`));
      break;
    }
  }
}
export function estimatePlot(result: KeynessResult, rows: KeynessRow[], chance: KeynessChanceResult | null, kind: RatioKind,
  groups: Labels, choice:RateChoice, width: number, height: number): KeyPlot {
  const left = 48, right = width - 12, top = 30, bottom = height - 76;
  const totalTokens=result.a.tokens+result.b.tokens;
  const countOf = (r: KeynessRow) => r.a.occurrences + r.b.occurrences;
  const rmin = (rows.length ? rows.reduce((low,row)=>Math.min(low,countOf(row)),Infinity) : 4) * .88;
  const rmax = (rows.length ? rows.reduce((high,row)=>Math.max(high,countOf(row)),0) : 5) * 1.15;
  const bounds = rows.map(r => r.log2Ratio);
  const lo = Math.min(-3.2, ...bounds) * 1.05, hi = Math.max(3.2, ...bounds) * 1.05;
  const x = (v: number) => left + Math.log(Math.max(rmin, v) / rmin) / Math.log(rmax / rmin) * (right - left);
  const y = (v: number) => top + (hi - v) / (hi - lo) * (bottom - top);
  const clampY = (v: number) => Math.max(top, Math.min(bottom, y(v)));
  const marks: SVGElement[] = [];
  if (chance && kind === "observed" && chance.bands.length) {
    for (const key of ["q99", "q95"] as const) {
      const band = chance.bands, values = band.map(b => [Math.min(right, x(b.rate*totalTokens/1e6)), clampY(b[key])]);
      const lower = [...band].reverse().map(b => [Math.min(right, x(b.rate*totalTokens/1e6)), clampY(-b[key])]);
      const coords = [[left, values[0][1]], ...values, [right, values.at(-1)![1]], [right, lower[0][1]], ...lower, [left, lower.at(-1)![1]]];
      marks.push(svg("polygon", { class: "key-band", points: coords.map(p => p.map(v => v.toFixed(2)).join(",")).join(" ") }));
    }
    marks.push(label(right,bottom-10,shortened("Grey: 95% and 99% of the ratios given by chance",right-left),"end"));
  }
  for (const n of [1, 2, 10, 100, 1000, 10000]) for (const s of n === 1 ? [1] : [1, -1]) {
    const yy = y(s * Math.log2(n));
    if (yy < top || yy > bottom) continue;
    marks.push(line(left, yy, right, yy, n === 1 ? "key-zero" : "key-grid"), label(left - 7, yy + 4, whole(n), "end"));
  }
  for (const n of [1, 10, 100, 1000, 10000, 100000, 1000000]) if (n >= rmin && n <= rmax) {
    marks.push(line(x(n), top, x(n), bottom), label(x(n), bottom + 18, whole(n)));
    if(choice!=="none")marks.push(label(x(n),bottom+35,`(${rate(proportional(n,totalTokens,Number(choice)))})`));
  }
  marks.push(label(left, 16, shortened(`Times more frequent in ${groups[0]}`, right-left), "start", "key-axis a"),
    label(left, height-21, shortened(`Times more frequent in ${groups[1]}`, right-left), "start", "key-axis b"),
    label(right,height-4,choice==="none"?"Occurrences in both groups":`Occurrences in both groups (${rateLabel(choice)})`,"end"));
  const points = rows.map(row => ({ row, x: x(countOf(row)), y: clampY(kind === "observed" ? row.log2Ratio : row.shrunken), radius: row.isKey ? 3.4 : 1.8, key: row.isKey }));
  dots(points,marks,result,groups,choice,kind==="observed");
  const iv = (p: Point): SVGElement | null => {
    const row = p.row;
    if (kind === "observed" && (row.low === null || row.high === null)) return null;
    const lo = kind === "observed" ? Math.log2(row.low!) : row.shrunkenLow;
    const hi = kind === "observed" ? Math.log2(row.high!) : row.shrunkenHigh;
    return line(p.x, clampY(lo), p.x, clampY(hi), `key-interval ${side(row)}`);
  };
  names(points, marks, left, right, top, bottom, 17, iv);
  const plot=frame(width, height, marks, points, "Ratio of each word by its occurrences, over the ratios that chance gives");plot.interval=iv;return plot;
}
export function textsPlot(result: KeynessResult, rows: KeynessRow[], groups: Labels, choice:RateChoice, width: number, height: number): KeyPlot {
  const left = 46, right = width - 12, top = 36, bottom = height - 52, w = right - left, h = bottom - top;
  const marks: SVGElement[] = [];
  for (let n = 0; n <= 100; n += 25) {
    const x = left + w * n / 100, y = bottom - h * n / 100;
    marks.push(line(x, top, x, bottom), line(left, y, right, y), label(x,bottom+19,`${n}%`), label(left-6,y+4,`${n}%`,"end"));
  }
  marks.push(line(left, bottom, right, top, "key-diagonal"),
    label(left, 18, shortened(`${groups[0]}: share of the texts`, w), "start", "key-axis a"),
    label(right, height - 8, shortened(`${groups[1]}: share of the texts`, w), "end", "key-axis b"));
  const points = rows.map(row => ({
    row, x: Math.max(left,Math.min(right,left+w*row.b.texts/result.b.texts+(spread(row.word)-.5)*Math.min(10,w/result.b.texts*.85))),
    y:Math.max(top,Math.min(bottom,bottom-h*row.a.texts/result.a.texts+(spread(row.word+"a")-.5)*Math.min(10,h/result.a.texts*.85))),
    radius: Math.max(1.3, Math.min(9, .75 + Math.sqrt(Math.max(row.a.occurrences,row.b.occurrences)) / 13)),key:row.isKey,
  }));
  dots(points,marks,result,groups,choice,false);
  names(points, marks, left, right, top, bottom, 17);
  const plot=frame(width, height, marks, points, "Words by the share of texts that contain them in each group");plot.reference=[left,bottom];return plot;
}

/** Poster layout preserves the log-ratio coordinate; displacement is only perpendicular to it. */
export function wordsPlot(result:KeynessResult, rows: KeynessRow[], groups: Labels, choice:RateChoice, width: number, height: number, tall: boolean): KeyPlot {
  const keys = rows.filter(r => r.isKey), chosen = [keys.filter(r => side(r) === "a").slice(0, tall ? 70 : 170), keys.filter(r => side(r) === "b").slice(0, tall ? 70 : 170)] as const;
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
    const s=side(row)==="a"?0:1, sign=s===0?-1:1;
    const pos=mid+sign*(absent(row)?extents[s]*step+edges[s]*.55:Math.abs(row.log2Ratio)*step);
    const size=Math.max(13,Math.min(tall?34:50,(tall?11:12)+(Math.log10(Math.max(proportional(row.a.occurrences,result.a.tokens,1e6),proportional(row.b.occurrences,result.b.tokens,1e6),8))-.9)*(tall?6.6:10.5)));
    const w=measure(row.word,size)+10,h=size*1.08, centre=tall?width/2:(height-34)/2;
    for(let n=0;n<400;n++){
      const off=Math.ceil(n/2)*(tall?5:3)*(n%2?1:-1),x=tall?centre+off:pos,y=tall?pos:centre+off;
      const rect=[x-w/2,y-h/2,x+w/2,y+h/2];
      if(rect[0]<4||rect[2]>width-4||rect[1]<22||rect[3]>height-(tall?22:38))continue;
      if(seen.some(b=>rect[0]<b[2]&&rect[2]>b[0]&&rect[1]<b[3]&&rect[3]>b[1]))continue;
      seen.push(rect); points.push({row,x,y,radius:Math.max(w,h)/2,key:true});
      const mark=svg("text",{class:`key-poster ${side(row)}`,x,y:y+size*.3,"text-anchor":"middle","data-key-word":row.word},row.word,svg("title",{},pointTitle(row,result,groups,choice)));
      mark.style.setProperty("--cw-type-keyness-poster-size",`${size}px`);marks.push(mark);break;
    }
  }
  const plot=frame(width,height,marks,points,"Key words by ratio");
  plot.interval=point=>{
    const {low,high}=point.row;if(low===null||high===null)return null;
    const place=(v:number)=>Math.max(4,Math.min(axis-4,mid-Math.log2(v)*step));
    return tall?line(4,place(low),4,place(high),`key-interval ${side(point.row)}`):line(place(low),height-34,place(high),height-34,`key-interval ${side(point.row)}`);
  };return plot;
}

export function highlight(plot: KeyPlot, word: string | null): void {
  const point=plot.points.find(p=>p.row.word===word);
  plot.selected.replaceChildren();
  plot.element.querySelectorAll("[data-key-word]").forEach(mark=>mark.classList.toggle("is-chosen",mark.getAttribute("data-key-word")===word));
  if(!point)return;
  const {x,y,row,radius}=point;
  if(plot.element.querySelector("[data-key-word]")){
    const iv=plot.interval?.(point);if(iv){iv.classList.add("key-interval-chosen");plot.selected.append(iv);}
    return;
  }
  const right=x < plot.drawing.width*.73;
  const iv=plot.interval?.(point);if(iv){iv.classList.add("key-interval-chosen");plot.selected.append(iv);}
  if(plot.reference)plot.selected.append(line(plot.reference[0],y,x,y,"key-guide"),line(x,y,x,plot.reference[1],"key-guide"));
  plot.selected.append(svg("circle",{cx:x,cy:y,r:radius+4,class:"key-ring"}),
    label(x+(right?1:-1)*(radius+8),y+7,row.word,right?"start":"end",`key-selected-name ${side(row)}`));
}
export function bindPlot(plot: KeyPlot, current:()=>string|null, pick:(word:string)=>void, ordered:()=>KeynessRow[]):void{
  const nearest=(e:PointerEvent)=>{const r=plot.element.getBoundingClientRect(), x=(e.clientX-r.left)*plot.drawing.width/r.width,y=(e.clientY-r.top)*plot.drawing.height/r.height;let best:Point|undefined,d=26**2;
    for(const p of plot.points){const score=(p.x-x)**2+(p.y-y)**2-(p.key?90:0);if(score<d){best=p;d=score;}}
    return best;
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
    const list=ordered();if(!list.length)return;
    const index=list.findIndex(r=>r.word===current()), delta=["ArrowRight","ArrowDown"].includes(e.key)?1:-1;
    const next=e.key==="Home"?0:e.key==="End"?list.length-1:Math.min(list.length-1,Math.max(0,index+delta));
    e.preventDefault();pick(list[next].word);
  });
  highlight(plot,current());
}

export function histogram(shuffle: KeynessShuffleResult, groups: Labels, word: string): SVGSVGElement {
  const width=360,height=230,baseline=height-38,extent=shuffle.log2Extent,max=Math.max(1,...shuffle.counts),w=width/shuffle.counts.length;
  const x=(value:number)=>width*(value+extent)/(2*extent);
  const marks=shuffle.counts.map((count,i)=>svg("rect",{class:"key-shuffle",x:i*w+.5,y:baseline-count/max*(baseline-24),width:Math.max(.5,w-1),height:count/max*(baseline-24)}));
  const ticks:SVGElement[]=[label(x(0),baseline+18,"1")];
  for(const sign of [-1,1]){let last=x(0);for(const n of [2,10,100,1000,10000]){
    const p=x(sign*Math.log2(n));if(p>12&&p<width-12&&Math.abs(p-last)>43){ticks.push(label(p,baseline+18,whole(n)));last=p;}
  }}
  const position=x(shuffle.observed),observedSide=shuffle.observed<0?"b":"a";
  return svg("svg",{class:"key-plot corpus-plot",viewBox:`0 0 ${width} ${height}`,role:"img","aria-label":"Ratios from 2,000 shuffles of the texts"},
    ...marks,line(0,baseline,width,baseline,"key-zero"),line(position,12,position,baseline,`key-observed ${observedSide}`),
    svg("circle",{class:observedSide,cx:position,cy:baseline,r:4}),
    label(position+(position>width*.6?-8:8),24,word,position>width*.6?"end":"start",`key-name ${observedSide}`),
    ...ticks,label(2,height-5,shortened(groups[1],width/2-8),"start","key-axis b"),label(width-2,height-5,shortened(groups[0],width/2-8),"end","key-axis a"));
}
/** Each bar represents one text; zero-rate texts retain their position. */
export function skyline(a: readonly KeynessTextCount[], b: readonly KeynessTextCount[], groups:Labels, choice:RateChoice, tiny=false): SVGSVGElement {
  const width=tiny?160:530,height=tiny?42:254,top=tiny?0:24,bottom=tiny?height:height-24;
  const sorted=[a,b].map(g=>[...g].sort((p,q)=>q.occurrences-p.occurrences||q.tokens-p.tokens||p.id-q.id));
  const max=Math.max(1,...sorted.flat().map(t=>t.occurrences));
  const peak=sorted.map(g=>g[0]?.occurrences??0),fraction=Math.max(.16,Math.min(.84,peak[0]/(peak[0]+peak[1]||1))),mid=top+(bottom-top)*fraction;
  const unit=Math.min((mid-top)*max/(peak[0]||1e-9),(bottom-mid)*max/(peak[1]||1e-9),bottom-top);
  const marks:SVGElement[]=[];
  sorted.forEach((g,s)=>g.forEach((t,i)=>{
    const h=t.occurrences/max*unit,w=width/g.length,x=i*w;
    const tip=`${fileName(t.title)}: ${whole(t.occurrences)} occurrences in ${whole(t.tokens)} tokens${optionalRate(t.occurrences,t.tokens,choice)}`;
    marks.push(svg("rect",{class:`key-sky ${s===0?"a":"b"}`,x,y:s===0?mid-h:mid,width:Math.max(.3,w-(w>3?1:0)),height:h}),
      svg("rect",{class:"key-sky-target",x,y:s===0?top:mid,width:w,height:s===0?mid-top:bottom-mid},svg("title",{},tip)));
  }));
  marks.push(line(0,mid,width,mid,"key-zero"));
  if(!tiny)marks.push(label(width,13,shortened(`${groups[0]}: ${a.filter(t=>t.occurrences>0).length} of ${a.length} texts`,width),"end","key-axis a"),
    label(width,height-6,shortened(`${groups[1]}: ${b.filter(t=>t.occurrences>0).length} of ${b.length} texts`,width),"end","key-axis b"));
  return svg("svg",{class:"key-plot corpus-plot",viewBox:`0 0 ${width} ${height}`,role:tiny?null:"img","aria-hidden":tiny?"true":null,"aria-label":tiny?null:`Occurrences of the word in every text. ${groups[0]} and ${groups[1]}.`},...marks);
}
