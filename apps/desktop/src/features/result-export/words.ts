import { askGroups, askList, type Build, type ListQuestion } from "../analyse/words/lists";
import { UNIT_HEADS, UNITS, MATCH_MODES, TYPE_CLASSES, partOfSpeech, rateName, type RateChoice } from "../analyse/words/names";
import type { Subcorpus } from "../analyse/scope/choice";
import { wordRowChoices } from "./options";
import { selectionRecord, slug, dpMeaning, dpNote, documentRate, count } from "./record";
import type { Cell, ExportSource, RecordFields } from "./types";

export function wordsExport(question: ListQuestion, total: number, build: Build, groups: readonly Subcorpus[], rate: RateChoice): ExportSource {
  const { unit, settings, scope, order }=question;
  const head=UNIT_HEADS[unit], label=UNITS.find(([k])=>k===unit)![1];
  const title=total.toLocaleString("en-GB")+" "+(unit==="types"&&settings.include==="alphabetic"?"alphabetic types":label.toLowerCase());
  return {
    id:"words", identity:JSON.stringify([build.corpusVersion,question.unit,settings,scope.selection,order,rate,groups.map(g=>g.name)]),
    title, addressable:scope.ids===null&&settings.query.trim()===""&&settings.matchMode==="contains"&&settings.include==="alphabetic"&&settings.upos===""&&settings.minimum===1&&!settings.hideStopwords&&!settings.caseSensitive&&order.key==="frequency"&&order.direction==="desc"&&rate==="none", name:"words", rows:wordRowChoices(total),
    columns:[
      {key:"rate",label:rate==="none"?"Rate per million":"Rate "+rateName(rate),checked:rate!=="none"},
      {key:"texts",label:"Texts",checked:true},
      {key:"dp",label:"DP",checked:true},
      ...(scope.ids===null&&groups.length>1?[{key:"subs",label:"Occurrences by subcorpus",checked:true,kind:"data" as const}]:[]),
    ],
    async read(options,signal){
      const chosen=this.rows[options.kind].find(r=>r.value===options.rows)!;
      const withRate=options.columns.has("rate"),withTexts=options.columns.has("texts"),withDp=options.columns.has("dp");
      const withGroups=scope.ids===null&&groups.length>1&&options.kind==="data"&&options.columns.has("subs");
      const base=rate==="none"?1000000:Number(rate);
      const columns=[head,...(unit==="lemmas"?["Part of speech"]:[]),"Occurrences",
        ...(withRate?[base===1000000?"Per million":"Per "+base.toLocaleString("en-GB")]:[]),
        ...(withTexts?["Texts"]:[]),...(withDp?["DP","Random DP"]:[]),...(withGroups?groups.map(g=>"Occurrences, "+g.name):[])];
      const rows: Cell[][]=[];
      signal.throwIfAborted();
      const page=await askList(question,0,build,chosen.count,true);
      signal.throwIfAborted();
      if(page.invalid||page.totalRows!==total||page.rows.length!==chosen.count) throw Error("The frequency list changed.");
      const docs=page.documents,tokens=page.tokens;
      const counts=withGroups?await askGroups(question,page.rows,build,true):[];
      signal.throwIfAborted();
      for(const [i,row] of page.rows.entries()){
        if(i%1000===0){signal.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,0));}
        if(withGroups && counts[i]?.length!==groups.length) throw Error("Subcorpus counts are unavailable.");
        const doc=options.kind==="doc";
        rows.push([row.token,...(unit==="lemmas"?[row.upos]:[]),doc?row.frequency.toLocaleString("en-GB"):row.frequency,
          ...(withRate?[doc?documentRate(row.share*base):row.share*base]:[]),...(withTexts?[doc?row.texts.toLocaleString("en-GB"):row.texts]:[]),...(withDp?[doc?row.dispersion.toFixed(2):row.dispersion,row.randomDp===null?null:doc?row.randomDp.toFixed(2):row.randomDp]:[]),
          ...(withGroups?groups.map((_,j)=>counts[i][j]):[])]);
      }
      const filters = unit === "partsOfSpeech" ? [] : [
        ...(settings.query.trim() ? [MATCH_MODES.find(([key])=>key===settings.matchMode)![1]+": “"+settings.query.trim()+"”"] : []),
        ...(unit === "types" ? [TYPE_CLASSES.find(([key])=>key===settings.include)![1]] : []),
        ...(unit === "lemmas" && settings.upos ? [partOfSpeech(settings.upos)] : []),
        ...(settings.hideStopwords ? ["Stopwords excluded"] : []),
        ...(unit !== "stems" && settings.caseSensitive ? ["Case sensitive"] : []),
      ];
      const minimum = unit === "partsOfSpeech" ? 1 : settings.minimum;
      const ordering = ({frequency:"Occurrences",token:head,range:"Texts",dispersion:"DP"}[order.key])+", "+(order.direction==="desc"?"descending":"ascending");
      const record:RecordFields=[
        ["Screen","Words, "+label], ...selectionRecord(scope),
        ["Selected texts",String(docs)],["Selected tokens",String(tokens)],
        ["Filters",filters.join("; ")||"None"],["Minimum occurrences",count(minimum)+" in the selected texts"],["Order",ordering],
        ["Rows",chosen.value==="all"?chosen.label+" "+label.toLowerCase():chosen.label+" of "+total.toLocaleString("en-GB")],...(withRate?[["Rate","Per "+base] as [string,string]]:[]),
      ];
      if(withDp)record.push(["DP",dpMeaning]);
      const name=unit==="types"&&settings.include==="alphabetic"?"alphabetic types":label.toLowerCase();
      const caption="Table 1. "+(order.key==="frequency"&&order.direction==="desc"?"The "+rows.length+" most frequent "+name:"The first "+rows.length+" "+name);
      const dataHeaders=[unit==="partsOfSpeech"?"part_of_speech":head.toLowerCase(),...(unit==="lemmas"?["part_of_speech"]:[]),"occurrences",
        ...(withRate?[base===1000000?"per_million":"per_"+base]:[]),...(withTexts?["texts"]:[]),...(withDp?["dp","random_dp"]:[]),
        ...(withGroups?groups.map(g=>"occurrences_"+slug(g.name).replace(/-/g,"_")):[])];
      const noteDetails = ["The first "+count(rows.length)+" of "+count(total)+" "+label.toLowerCase()+", in "+(order.direction==="desc"?"descending":"ascending")+" order of "+({frequency:"occurrences",token:head.toLowerCase(),range:"texts",dispersion:"DP"}[order.key])+".",
        ...filters.filter(f=>f!=="Alphabetic").map(f=>f+"."),
        ...(minimum!==1?["Minimum "+count(minimum)+" occurrences in the selected texts."]:[]),
        ...(withRate?["Rate: occurrences per "+count(base)+" tokens."]:[]),
        ...(withTexts?["Texts: number of texts containing the form."]:[]),
        ...(withDp?[dpNote]:[])];
      return {caption,columns:options.kind==="data"?dataHeaders:columns,rows,record,noteDetails};
    },
  };
}
