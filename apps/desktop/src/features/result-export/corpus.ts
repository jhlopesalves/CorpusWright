import type { TextSize } from "../analyse/corpus/answers";
import { fileName } from "../analyse/corpus/format";
import type { CorpusOverview, DocumentGroup } from "../analyse/ipc";
import { TOP_FOLDER } from "../analyse/corpus/profile";
import { wordRowChoices } from "./options";
import { count } from "./record";
import type { Cell, ExportSource, RecordFields } from "./types";

export function corpusExport(overview:CorpusOverview,sizes:readonly TextSize[],groups:readonly DocumentGroup[]):ExportSource|null {
  if(sizes.length!==overview.documentCount||sizes.some(t=>t.types===undefined)||!sizes.length)return null;
  const names=new Map(groups.flatMap(g=>g.documentIds.map(id=>[id,g.name??TOP_FOLDER] as const)));
  const ordered=[...sizes].sort((a,b)=>a.id-b.id);
  return {id:"corpus",identity:overview.buildSignature,addressable:true,title:count(sizes.length)+" texts",name:"texts",
    rows:wordRowChoices(sizes.length),mandatory:["Text","Subcorpus","Tokens","Types"],columns:[],dataHelp:"One row for each text, without rounding.",
    async read(options,signal){
      const choice=this.rows[options.kind].find(r=>r.value===options.rows)!;
      const doc=options.kind==="doc",body:Cell[][]=[];
      for(const [i,item] of ordered.slice(0,choice.count).entries()){
        if(i%1000===0){signal.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,0));}
        body.push([fileName(item.sourcePath),names.get(item.id)??"",doc?count(item.tokens):item.tokens,doc?count(item.types!):item.types!]);
      }
      const shown=choice.value==="all"?"All "+count(sizes.length)+" texts":"The first "+count(choice.count)+" of "+count(sizes.length)+" texts";
      const record:RecordFields=[["Screen","Corpus"],["Selection","Whole corpus"],["Order","Corpus order"],["Rows",shown],
        ["Types","Distinct types in each text, using the aggregation keys of the analysis build."]];
      return {caption:"Table 1. Texts",columns:doc?["Text","Subcorpus","Tokens","Types"]:["text","subcorpus","tokens","types"],rows:body,record,
        noteDetails:[shown+", in corpus order.","Types: distinct forms in each text, as defined by the tokenisation and case handling of the analysis."]};
    }};
}
