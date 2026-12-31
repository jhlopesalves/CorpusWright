import { expect,it } from "vitest";
import { partsExport } from "../../src/features/result-export/parts";
import { WHOLE_CORPUS } from "../../src/features/analyse/scope/choice";
import type { KeynessPartsResult } from "../../src/generated/KeynessPartsResult";
const result:KeynessPartsResult={a:{texts:3,tokens:100,longestShare:.4},b:{texts:4,tokens:200,longestShare:.3},compared:1,rows:[
 {upos:"NOUN",a:4,b:16,expected:8,difference:-4,ratio:.5,low:.25,high:.75,differenceLow:-6,differenceHigh:-2,adjustedP:.0004,isKey:true},
 {upos:"VERB",a:0,b:2,expected:1,difference:-1,ratio:null,low:null,high:null,differenceLow:null,differenceHigh:null,adjustedP:null,isKey:false}
]};
const comparison={names:["Science","Parliament"] as const,query:{a:WHOLE_CORPUS.selection,b:null}};
const signal=new AbortController().signal;
const options={kind:"data" as const,format:"xlsx" as const,rows:"all",seed:1,context:10,columns:new Set(["difference","ratio","p"])};
it("keeps exact unturned results and empty unavailable cells in both views",async()=>{
 for(const view of ["differences","table"] as const){
  const source=partsExport(comparison,result,view,"none",1);
  const data=await source.read(options,signal);
  expect(data.rows[0].slice(2)).toEqual([4,16,8,-4,-6,-2,.5,.25,.75,.0004,true]);
  expect(data.rows[1].slice(2)).toEqual([0,2,1,-1,null,null,null,null,null,null,false]);
  const doc=await source.read({...options,kind:"doc",format:"docx"},signal);
  expect(doc.rows[0].slice(-4)).toEqual(["2.00","1.33 to 4.00","< 0.001","Yes"]);
  expect(doc.rows[1].slice(-4)).toEqual([null,null,null,"No"]);
  expect(doc.record.some(([key])=>key==="Group A text numbers")).toBe(false);
 }
});

it("uses whole counts from 100 and marks missing comparisons explicitly",async()=>{
 const large={...result,rows:[{...result.rows[0],expected:35199,difference:88918,differenceLow:34.9,differenceHigh:93},result.rows[1]]};
 const doc=await partsExport(comparison,large,"table","none",1).read({...options,kind:"doc",format:"docx"},signal);
 expect(doc.rows[0].slice(4,7)).toEqual(["35,199","88,918","34.9 to 93.0"]);
 expect(doc.noteDetails).toContain("Verb has no rate comparison and counts as not marked.");
 expect(Object.fromEntries(doc.record)["Without a rate comparison"]).toBe("1");
});
