import { expect,it } from "vitest";
import { dispersionExport } from "../../src/features/result-export/dispersion";
import { initialDispersion } from "../../src/features/analyse/search/dispersion-view";
import { WHOLE_CORPUS } from "../../src/features/analyse/scope/choice";

it("exports every selected text including zero occurrences, preserving the table order and exact values",async()=>{
 const sizes=[{id:0,path:"private/a.txt",sourcePath:"/home/private/a.txt",tokens:40},{id:1,path:"private/b.txt",sourcePath:"/home/private/b.txt",tokens:80}];
 const groups=[{name:"",texts:2,rates:[{id:1,title:"b.txt",subcorpus:"",occurrences:3,tokens:80,rate:3/80,share:1}]}];
 const source=dispersionExport({query:"word",caseSensitive:false,scope:WHOLE_CORPUS},initialDispersion(),groups,sizes,[],2,120,1);
 const data=await source.read({kind:"data",format:"xlsx",rows:"all",context:10,seed:1,columns:new Set(["share","rate"])},new AbortController().signal);
 expect(data.rows).toEqual([["b.txt",3,80,37500,1],["a.txt",0,40,0,0]]);
 expect(JSON.stringify(data)).not.toContain("private/");
 const doc=await source.read({kind:"doc",format:"docx",rows:"1",context:10,seed:1,columns:new Set()},new AbortController().signal);
 expect(doc.rows).toEqual([["b.txt","3","80"]]);
 const rated=await source.read({kind:"doc",format:"docx",rows:"1",context:10,seed:1,columns:new Set(["rate"])},new AbortController().signal);
 expect(rated.rows).toEqual([["b.txt","3","80","37,500"]]);
});
