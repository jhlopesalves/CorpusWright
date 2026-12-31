import { expect,it } from "vitest";
import { corpusExport } from "../../src/features/result-export/corpus";
import type { CorpusOverview } from "../../src/features/analyse/ipc";
it("exports names without paths and the core's exact per-text counts in corpus order",async()=>{
 const overview={documentCount:2,buildSignature:"test"} as CorpusOverview;
 const texts=[{id:1,path:"b.txt",sourcePath:"/private/b.txt",tokens:4,types:3},{id:0,path:"a.txt",sourcePath:"/private/a.txt",tokens:3,types:2}];
 const groups=[{name:"Reports",path:"/private",documentIds:[0,1],tokenCount:7}];
 const source=corpusExport(overview,texts,groups)!;
 const data=await source.read({kind:"data",format:"xlsx",rows:"all",context:10,seed:1,columns:new Set()},new AbortController().signal);
 expect(data.rows).toEqual([["a.txt","Reports",3,2],["b.txt","Reports",4,3]]);
 expect(JSON.stringify(data)).not.toContain("/private");
 expect(corpusExport(overview,[{...texts[0],types:undefined},texts[1]],groups)).toBeNull();
});
