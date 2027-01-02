import { expect,it } from "vitest";
import { partsExport } from "../../src/features/result-export/parts";
import { WHOLE_CORPUS } from "../../src/features/analyse/scope/choice";
import type { KeynessPartsResult } from "../../src/generated/KeynessPartsResult";
const result:KeynessPartsResult={a:{texts:3,contributingTexts:3,tokens:100,longestShare:.4},b:{texts:4,contributingTexts:4,tokens:200,longestShare:.3},compared:1,testAvailable:false,rows:[
 {upos:"NOUN",a:4,b:16,expected:8,difference:-4,ratio:.5,low:.25,high:.75,comparisonUnavailable:null,differenceLow:-6,differenceHigh:-2,adjustedP:.0004,isKey:false},
 {upos:"VERB",a:0,b:2,expected:1,difference:-1,ratio:null,low:null,high:null,comparisonUnavailable:"The class is absent from one group.",differenceLow:null,differenceHigh:null,adjustedP:null,isKey:false}
]};
const comparison={names:["Science","Parliament"] as const,query:{a:WHOLE_CORPUS.selection,b:null}};
const signal=new AbortController().signal;
const options={kind:"data" as const,format:"xlsx" as const,rows:"all",seed:1,context:10,columns:new Set(["difference","ratio","p"])};
it("keeps exact unturned results and empty unavailable cells in both views",async()=>{
 for(const view of ["differences","table"] as const){
  const source=partsExport(comparison,result,view,"none",1);
  const data=await source.read(options,signal);
  expect(data.rows[0].slice(2)).toEqual([4,16,8,-4,-6,-2,.5,.25,.75,.0004,null,false,true,null]);
  expect(data.rows[1].slice(2)).toEqual([0,2,1,-1,null,null,null,null,null,null,null,false,false,"The class is absent from one group."]);
  const doc=await source.read({...options,kind:"doc",format:"docx"},signal);
  expect(doc.rows[0].slice(-4)).toEqual(["2.00","1.33 to 4.00","< 0.001","Not available"]);
  expect(doc.rows[1].slice(-4)).toEqual([null,null,null,"Not available"]);
  expect(doc.record.some(([key])=>key==="Group A text numbers")).toBe(false);
 }
});

it("uses whole counts from 100 and marks missing comparisons explicitly",async()=>{
 const large={...result,rows:[{...result.rows[0],expected:35199,difference:88918,comparisonUnavailable:null,differenceLow:34.9,differenceHigh:93},result.rows[1]]};
 const doc=await partsExport(comparison,large,"table","none",1).read({...options,kind:"doc",format:"docx"},signal);
 expect(doc.rows[0].slice(4,7)).toEqual(["35,199","88,918","34.9 to 93.0"]);
 expect(doc.noteDetails).toContain("Verb has no inferential rate comparison.");
 expect(Object.fromEntries(doc.record)["Without an inferential rate comparison"]).toBe("1");
});

it("explains unavailable marking even with adjusted p-values hidden",async()=>{
 const doc=await partsExport(comparison,result,"table","none",1).read({...options,kind:"doc",format:"docx",columns:new Set(["ratio"])},signal);
 expect(doc.columns).not.toContain("Adjusted p-value");
 expect(doc.rows[0].at(-1)).toBe("Not available");
 expect(doc.noteDetails).toContain("Marks are unavailable pending validation.");
 const enabled=await partsExport(comparison,{...result,testAvailable:true,rows:[{...result.rows[0],isKey:true},result.rows[1]]},"table","none",1).read({...options,kind:"doc",format:"docx"},signal);
 expect(enabled.rows.map(row=>row.at(-1))).toEqual(["Yes","No"]);
});

it("keeps strong effects and distinguishes withheld decisions at both size boundaries", async()=>{
 for(const size of [19,20]){
   const compared={...result,a:{...result.a,texts:size+1,contributingTexts:size},b:{...result.b,texts:20,contributingTexts:20}};
   const source=partsExport(comparison,compared,"differences","none",1);
   const data=await source.read(options,signal);
   expect(data.rows[0].slice(-8)).toEqual([.5,.25,.75,.0004,null,false,true,null]);
   expect(Object.fromEntries(data.record)["Contributing texts"]).toBe(size+" / 20");
   const doc=await source.read({...options,kind:"doc",format:"docx",columns:new Set(["ratio"])},signal);
   expect(doc.rows[0].slice(-3)).toEqual(["2.00","1.33 to 4.00","Not available"]);
   expect(doc.noteDetails).toContain("Marks are unavailable pending validation.");
 }
});


it("rounds near-equal ratios and intervals in Word, preserving exact data",async()=>{
 const ratio=1.0006382882463154,low=0.9993617117536846,high=1.000849284312;
 const near={...result,rows:[{...result.rows[0],difference:0.1,ratio,low,high},
  {...result.rows[0],difference:-0.1,ratio:1/ratio,low:1/high,high:1/low}]};
 for(const view of ["differences","table"] as const){
  const source=partsExport(comparison,near,view,"none",1);
  const doc=await source.read({...options,kind:"doc",format:"docx"},signal);
  expect(doc.rows.map(row=>row.slice(-4,-2))).toEqual([["1.0006","0.9994 to 1.0008"],["1.0006","0.9994 to 1.0008"]]);
  for(const format of ["xlsx","csv"] as const){
   const data=await source.read({...options,format},signal);
   expect(data.rows.map(row=>row.slice(8,11))).toEqual([[ratio,low,high],[1/ratio,1/high,1/low]]);
  }
 }
});
