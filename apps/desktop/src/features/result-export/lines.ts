import { fileName, hasTextAttributions, textAttribution } from "../analyse/corpus/format";
import type { ConcordanceRow } from "../analyse/ipc";
import type { Subcorpus } from "../analyse/scope/choice";
import { contextPieces, tidy, nodeText } from "../analyse/search/line-text";
import type { LineFilter, LineKey, SearchAnswers } from "../analyse/search/asks";
import { withoutLabelMarks } from "../../shared/speaker-labels";
import { resultDp, selectionRecord, slug, count } from "./record";
import { lineRowChoices, sampleIndices } from "./options";
import type { Cell, ExportSource, RecordFields } from "./types";

export function linesExport(answers:SearchAnswers, keys:readonly LineKey[],filter:LineFilter|null,total:number,
  groups:readonly Subcorpus[],version:number): ExportSource {
  const {query,caseSensitive,scope}=answers.question;
  const label=total.toLocaleString("en-GB")+" "+(total===1?"line":"lines");
  const names: Record<LineKey,string> = {node:"Query",left1:"First word to the left",left2:"Second word to the left",left3:"Third word to the left",right1:"First word to the right",right2:"Second word to the right",right3:"Third word to the right"};
  const order=keys.join(",")==="right1,right2,right3"?"First, second and third word to the right":keys.length?keys.map(key=>names[key]).join("; "):"Corpus order";
  return {
    id:"lines",identity:JSON.stringify([version,query,caseSensitive,scope.selection,keys,filter,total]),
    title:query+", "+label,addressable:scope.ids===null&&!caseSensitive&&!filter&&keys.join(",")==="right1,right2,right3",name:slug(query),rows:lineRowChoices(total),
    columns:[{key:"source",label:"Source of each line",checked:true},{key:"gap",label:"Blank in place of the query",checked:false,kind:"doc"}],
    async read(options,signal){
      const selected=this.rows[options.kind].find(r=>r.value===options.rows)!;
      const sample=selected.value==="sample"?sampleIndices(total,selected.count,options.seed):null;
      const sources=options.columns.has("source"),credits=hasTextAttributions();
      const columns=["Line","Left","Node","Right",...(sources?["Text","Subcorpus"]:[]),...(credits?["Licence","Credit","Source address"]:[])];
      const rows:Cell[][]=[];
      const style={keys,filter,caseSensitive,words:options.kind==="doc"?options.context:0};
      let docs=0,tokens=0;
      let dispersion: Parameters<typeof resultDp>[0]=null;
      function add(row:ConcordanceRow){
        const credit=textAttribution(row.sourcePath);
        const group=groups.find(g=>g.ids.includes(row.documentIndex));
        const context=(side:"left"|"right")=>{
          const text=contextPieces(side,row,style).map(p=>p.text).join("").trim();
          return options.kind==="doc"?text:withoutLabelMarks(text);
        };
        const attribution=credit as (typeof credit & {licence?:string}) | undefined;
        // Built-in credit and licence cannot be removed from the data or the document.
        rows.push([rows.length+1,context("left"),options.kind==="doc"?tidy(row.nodeText??row.node):nodeText(row),context("right"),
          ...(sources?[fileName(row.sourcePath),group?.name??""]:[]),...(credits?[attribution?.licence??"",credit?.credit??"",credit?.link??""]:[])]);
      }
      const wanted=sample?new Set(sample):null;
      // Read only the pages that contain a requested line, in the given order.
      const offsets=sample?[...new Set(sample.map(i=>Math.floor(i/500)*500))]:Array.from({length:Math.ceil(selected.count/500)},(_,i)=>i*500);
      for(const offset of offsets){
        signal.throwIfAborted();
        const page=await answers.lines(keys,filter,offset,500);
        signal.throwIfAborted();
        if(page.totalHits!==total||!page.rows)throw Error("The concordance changed.");
        docs=page.selectedDocumentsTotal;tokens=page.selectedTokensTotal;dispersion=page;
        for(const [i,row] of page.rows.entries()){
          if(wanted?wanted.has(offset+i):rows.length<selected.count)add(row);
        }
      }
      if(rows.length!==selected.count)throw Error("The selected lines are unavailable.");
      const filterText=filter ? "“"+filter.word+"” within "+filter.window+" tokens "+(filter.side==="both"?"on either side":"to the "+filter.side)+" of the query ("+filter.as+")" : "";
      const record:RecordFields=[
        ["Screen","Search, Concordance"],...selectionRecord(scope),["Selected texts",String(docs)],["Selected tokens",String(tokens)],
        ["Query",query],["Case",caseSensitive?"Sensitive":"Ignored"],
        ["Order",order],["Rows",selected.value==="all"?selected.label+" occurrences":selected.label+" of "+total.toLocaleString("en-GB")],
        ...resultDp(dispersion).record,
        ["Context",options.kind==="doc"?options.context+" words on each side":"Full context (20 tokens on each side)"],
        ...(filter?[["Line filter",filterText] as [string,string]]:[]),
        ...(sample?[["Sample seed",String(options.seed)] as [string,string]]:[]),
      ];
      const sorted = order==="First, second and third word to the right"?"the first, second and third words to the right":order.toLowerCase();
      const noteDetails=[(sample?"A random sample of "+count(selected.count)+" of "+count(total)+" occurrences, seed "+options.seed:selected.value==="all"?"All "+count(total)+" occurrences":"The first "+count(selected.count)+" of "+count(total)+" occurrences")+", "+(keys.length?"sorted by "+sorted:"in corpus order")+".",
        ...resultDp(dispersion).notes,
        ...(caseSensitive?["Case sensitive."]:[]),...(filter?["Filter: "+filterText+"."]:[]),
        ...(options.context!==10?["Context: "+options.context+" words on each side."]:[]),
        ...(options.columns.has("gap")?["The query is blanked in each line."]:[])];
      return {noteDetails,speakerLabels:options.kind==="doc",caption:query,columns:options.kind==="data"?columns.map(c=>c.toLowerCase().replace(/ /g,"_")):columns,rows,record,concordance:true,blankNode:options.kind==="doc"&&options.columns.has("gap")};
    },
  };
}
