import { expect, it } from "vitest";
import { collocatesExport, listedCollocates } from "../../src/features/result-export/collocates";
import { initialCollocates } from "../../src/features/analyse/search/collocates-view";
import { WHOLE_CORPUS } from "../../src/features/analyse/scope/choice";
import type { ConcordanceCollocationResult } from "../../src/features/analyse/ipc";

it("keeps the exact collocate order, counts and nullable measures of the list",async()=>{
  const {settings,order}=initialCollocates();
  const row={surface:"example",o11:5,o12:95,o21:2,o22:898,collocateFrequency:7,positionCounts:{left:[1,2,0,0,0],right:[0,2,0,0,0]},g2:19.1234567,mi:1.1,mi3:2,logRatio:null,tScore:2.5,zScore:3};
  const answer={fNode:20,totalCandidates:2001,associationCandidates:2001,associationRows:[row],rows:[row,{...row,surface:"unattracted",o21:900,o22:0}]} as ConcordanceCollocationResult;
  const source=collocatesExport({query:"word",caseSensitive:false,scope:WHOLE_CORPUS},settings,order,answer,2,1000,1);
  const data=await source.read({kind:"data",format:"xlsx",rows:"all",context:10,seed:1,columns:new Set(["current","other","frequency","position"])},new AbortController().signal);
  expect(data.rows).toEqual([["example",5,7,19.1234567,null,1.1,2,3,2.5,0,0,0,2,1,0,2,0,0,0]]);
  const doc=await source.read({kind:"doc",format:"docx",rows:"1",context:10,seed:1,columns:new Set(["current","position"])},new AbortController().signal);
 expect(source.columns.find(c=>c.key==="position")?.checked).toBe(false);
 expect(doc.columns).toEqual(["Collocate","Co-occurrences","G²","L5","L4","L3","L2","L1","R1","R2","R3","R4","R5"]);
 expect(doc.rows[0]).toEqual(["example","5","19.1","0","0","0","2","1","0","2","0","0","0"]);
 expect(data.columns.slice(-10)).toEqual(["left_5","left_4","left_3","left_2","left_1","right_1","right_2","right_3","right_4","right_5"]);
 expect(data.columns[2]).toBe("occurrences");
 const other=await source.read({kind:"doc",format:"docx",rows:"1",context:10,seed:1,columns:new Set(["current","other","frequency"])},new AbortController().signal);
 expect(other.rows[0]).toEqual(["example","5","7","19.1",null,"1.10","2.00","3.00","2.50"]);
 expect(new Map(data.record).get("Candidates")).toBe("The core returns the first 1 of 2,001 candidates.");
 const withRatio={...row,logRatio:1.5};
 const ratioAnswer={...answer,associationRows:[withRatio]};
 const ratio=collocatesExport({query:"word",caseSensitive:false,scope:WHOLE_CORPUS},settings,{...order,measure:"logRatio"},ratioAnswer,2,1000,1);
 const result=await ratio.read({kind:"data",format:"xlsx",rows:"all",context:10,seed:1,columns:new Set(["current"])},new AbortController().signal);
 const explanation="Words without a defined log ratio are omitted when the association list is ordered by log ratio.";
 expect(new Map(result.record).get("Filter")).toContain(explanation);
 expect(result.noteDetails).toContain(explanation);
 expect(result.rows).toEqual([["example",5,1.5]]);

});


it("uses the separately ranked attraction list for every association measure", () => {
  const attracted = {surface:"attracted"}, repelled = {surface:"repelled"};
  const answer = {rows:[repelled], associationRows:[attracted]} as ConcordanceCollocationResult;
  const {order} = initialCollocates();
  for (const measure of ["g2","mi","mi3","logRatio","zScore","tScore"] as const) {
    expect(listedCollocates(answer,{...order,measure,by:"association"})).toEqual([attracted]);
    expect(listedCollocates(answer,{...order,measure,by:"nearQuery"})).toEqual([repelled]);
  }
});
