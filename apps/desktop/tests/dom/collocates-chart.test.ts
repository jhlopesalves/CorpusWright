import { expect, it } from "vitest";
import { drawCollocates, extentOf } from "../../src/features/analyse/search/collocates-chart";
import type { ConcordanceCollocateRow } from "../../src/generated/ConcordanceCollocateRow";
const row=(surface:string,logRatio:number|null):ConcordanceCollocateRow=>({surface,logRatio,o11:5,o12:495,o21:100,o22:0,collocateFrequency:105,g2:42,mi:-4,mi3:1,zScore:-8,tScore:-4,positionCounts:{left:[0,0,0,0,0],right:[5,0,0,0,0]}});
it("includes zero and every finite log ratio without clipping or inverting the plot",()=>{
 for(const values of [[-6.643856],[-9,-7,-3],[-8,0,10],[1,3,5],[0]]){
  const rows=values.map((v,i)=>row("word"+i,v));
  const extent=extentOf(rows)!;
  const chart=drawCollocates(rows,extent,"g2","one token",{width:800,height:450,scale:1},()=>30);
  const line=chart.marks.find(m=>m.textContent?.startsWith("Equal relative frequency"))!;
  expect(Number(line.getAttribute("y"))).toBeGreaterThanOrEqual(23);
  expect(Number(line.getAttribute("y"))).toBeLessThanOrEqual(406);
  const points=rows.map(r=>chart.points.find(p=>p.word===r.surface)!);
  for(const p of points){expect(p.y).toBeGreaterThanOrEqual(30);expect(p.y).toBeLessThanOrEqual(406);}
  for(let i=1;i<points.length;i++)expect(points[i].y).toBeLessThan(points[i-1].y);
 }
});
it("does not offer an extent for missing or nonfinite plotted values",()=>{
 expect(extentOf([])).toBeNull();
 expect(extentOf([row("inside",null),row("invalid",Infinity)])).toBeNull();
});
