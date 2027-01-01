import { expect, it } from "vitest";
import { keynessExport, documentRatio, exportP } from "../../src/features/result-export/keyness";
import type { KeynessRow } from "../../src/generated/KeynessRow";
import type { ExportOptions } from "../../src/features/result-export/types";

const side={occurrences:20,texts:10,dp:.4, randomDp: 0.1};
const word:KeynessRow={word:"example",a:side,b:side,evidence:10,adjustedP:.0002,isKey:true,fittedRateA:.02,fittedRateB:.04,directionDisagreement:false,isStopword:false,log2Ratio:-1,ratio:.5,low:.25,high:.8,shrunken:-.5,shrunkenLow:-1,shrunkenHigh:-.1};
const missing={...word,word:"hon",low:null,high:null,adjustedP:1,isKey:false};
const q={identity:"test",addressable:true,result:{a:{texts:20,contributingTexts:20,tokens:2000},b:{texts:20,contributingTexts:20,tokens:1000},wordsCompared:2,testAvailable:true,keyWords:1,rows:[word,missing]},rows:[word,missing],marked:[word],labels:["A","B"] as const,ratio:"observed" as const,rate:"none" as const,settings:[["Include","Alphabetic"],["Order","Evidence, descending"],["Stopwords","Included"]] as [string,string][]};
const opts:ExportOptions={kind:"doc",format:"docx",rows:"1",context:10,seed:1,columns:new Set(["ratio","p"])};

it("turns the document ratio and interval together, but never turns the data",async()=>{
  expect(documentRatio(word,"observed")).toEqual([2,1.25,4]);
  expect(exportP(missing)).toBeNull();
  const source=keynessExport(q);
  const doc=await source.read(opts,new AbortController().signal);
  expect(doc.noteDetails[0]).toBe("The first 1 of 1 key words, in descending order of evidence.");
  expect(doc.noteDetails.join(" ")).not.toContain("no rate comparison");
  expect(doc.columns).not.toContain("More frequent in");
  expect(doc.caption).toContain("The word is more frequent in B");
  expect(doc.rows[0]).toEqual(["example","20","20","2.00","1.25 to 4.00","< 0.001"]);
  const data=await source.read({...opts,kind:"data",format:"xlsx",rows:"all"},new AbortController().signal);
  expect(data.rows[0]).toEqual(["example",true,"B",20,20,.5,.25,.8,.0002]);
  expect(data.rows[1].at(-1)).toBeNull();
  expect(new Map(data.record).get("Rows")).toBe("All 2 words compared");
  expect(new Map(data.record).get("Unavailable rate comparisons")).toContain("One word has no rate comparison.");
});
it("shows More frequent in for mixed directions",async()=>{
  const other={...word,word:"other",a:{...side,occurrences:80},ratio:2,low:1.2,high:4,adjustedP:.01234};
  const doc=await keynessExport({...q,rows:[word,other],marked:[word,other]}).read({...opts,rows:"2"},new AbortController().signal);
  expect(doc.columns).toContain("More frequent in");
  expect(doc.rows[1][1]).toBe("A");
  expect(doc.rows[1].at(-1)).toBe("0.012");
});

it("formats rates only for Word", async()=>{
  const source=keynessExport(q);
  const doc=await source.read({...opts,columns:new Set(["rate","dp"])},new AbortController().signal);
  expect(doc.rows[0].slice(-2)).toEqual(["10,000","20,000"]);
  expect(doc.noteDetails.join(" ")).toContain("DP: deviation of proportions");
  expect(doc.columns).toEqual(expect.arrayContaining(["DP, A","Random DP, A","DP, B","Random DP, B"]));
  expect(new Map(doc.record).get("DP")).not.toContain("DP:");
  const data=await source.read({...opts,kind:"data",format:"xlsx",rows:"all",columns:new Set(["rate"])},new AbortController().signal);
  expect(data.rows[0].slice(-2)).toEqual([10000,20000]);
});


it("keeps both DP values paired with the correct data headers", async () => {
  const data = await keynessExport(q).read({...opts,kind:"data",format:"xlsx",rows:"all",columns:new Set(["dp"])},new AbortController().signal);
  expect(data.columns.slice(-4)).toEqual(["dp_a","random_dp_a","dp_b","random_dp_b"]);
  expect(data.rows[0].slice(-4)).toEqual([.4,.1,.4,.1]);
  expect(data.rows.every(row=>row.length===data.columns.length)).toBe(true);
});
