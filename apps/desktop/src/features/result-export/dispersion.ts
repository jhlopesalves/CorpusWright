import type { TextSize } from "../analyse/corpus/answers";
import { fileName } from "../analyse/corpus/format";
import type { SearchQuestion } from "../analyse/search/asks";
import type { DispersionState } from "../analyse/search/dispersion-view";
import type { TextGroup, TextRate } from "../analyse/search/dispersion-figure";
import { rateName } from "../analyse/words/names";
import type { Subcorpus } from "../analyse/scope/choice";
import { wordRowChoices } from "./options";
import { resultDp, count, documentRate, selectionRecord, slug } from "./record";
import type { Cell, ExportSource, RecordFields } from "./types";

const names = {title:"Text",subcorpus:"Subcorpus",occurrences:"Occurrences",tokens:"Tokens",rate:"Rate",share:"Share of occurrences"};
const compare = new Intl.Collator("en-GB",{sensitivity:"base",numeric:true}).compare;
export function orderedTexts(rows: readonly TextRate[], {by,ascending}: DispersionState["order"]): TextRate[] {
  return [...rows].sort((one,other)=>{
    const [first,second]=[one[by],other[by]];
    const order=typeof first==="string"?compare(first,second as string):first-(second as number);
    return order*(ascending?1:-1)||other.occurrences-one.occurrences||one.id-other.id;
  });
}

export function dispersionExport(question:SearchQuestion,state:DispersionState,groups:readonly TextGroup[],sizes:readonly TextSize[],
  subcorpora:readonly Subcorpus[],texts:number,tokens:number,version:number,dp:Parameters<typeof resultDp>[0]=null):ExportSource {
  const {query,scope,caseSensitive}=question;
  const hits=groups.flatMap(g=>g.rates);
  const hitIds=new Set(hits.map(r=>r.id));
  const groupNames=new Map(subcorpora.flatMap(g=>g.ids.map(id=>[id,g.name] as const)));
  const all=orderedTexts([...hits,...sizes.filter(s=>(scope.ids===null||scope.ids.has(s.id))&&!hitIds.has(s.id)).map(s=>({
    id:s.id,title:fileName(s.path),subcorpus:groupNames.get(s.id)??"",occurrences:0,tokens:s.tokens,rate:0,share:0,
  }))],state.order);
  const listed=orderedTexts(hits,state.order);
  const base=state.per==="none"?1000000:Number(state.per);
  const order=names[state.order.by]+", "+(state.order.ascending?"ascending":"descending");
  const rows=wordRowChoices(listed.length);
  const total=hits.reduce((sum,r)=>sum+r.occurrences,0);
  return {id:"dispersion",identity:JSON.stringify([version,query,scope.selection,caseSensitive,state,texts,tokens]),
    title:query+", "+count(total)+" occurrences in "+count(hits.length)+" texts",name:"dispersion-"+slug(query),
    addressable:scope.ids===null&&!caseSensitive&&state.per==="none"&&state.order.by==="occurrences"&&!state.order.ascending&&state.view==="figure",
    rows:{doc:rows.doc,data:[{value:"all",label:"All "+count(all.length)+" texts",count:all.length},...(all.length!==listed.length?[{value:"hits",label:"The "+count(listed.length)+" texts with the query",count:listed.length}]:[])]},
    mandatory:["Occurrences","Tokens"],dataHelp:"One row for each text, without rounding.",
    columns:[{key:"rate",label:state.per==="none"?"Rate per million":"Rate "+rateName(state.per),checked:state.per!=="none"},{key:"share",label:"Share of occurrences",checked:true}],
    async read(options,signal){
      const doc=options.kind==="doc",choice=this.rows[options.kind].find(r=>r.value===options.rows)!;
      const hasRate=options.columns.has("rate"),hasShare=options.columns.has("share"),hasGroup=subcorpora.length>0;
      const source=doc||choice.value==="hits"?listed:all;
      const columns=["Text",...(hasGroup?["Subcorpus"]:[]),"Occurrences","Tokens",...(hasRate?["Per "+count(base)]:[]),...(hasShare?["Share of occurrences"]:[])];
      const body:Cell[][]=[];
      for(const [i,row] of source.slice(0,choice.count).entries()){
        if(i%1000===0){signal.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,0));}
        body.push([row.title,...(hasGroup?[row.subcorpus]:[]),doc?count(row.occurrences):row.occurrences,doc?count(row.tokens):row.tokens,
          ...(hasRate?[row.tokens===0?null:doc?documentRate(row.rate*base):row.rate*base]:[]),
          ...(hasShare?[doc?(row.share*100).toFixed(1)+"%":row.share]:[])]);
      }
      const rowNote=doc?"The first "+count(choice.count)+" of "+count(listed.length)+" texts with the query":choice.label;
      const record:RecordFields=[...resultDp(dp).record,["Screen","Search, Dispersion"],...selectionRecord(scope),["Selected texts",String(texts)],["Selected tokens",String(tokens)],
        ["Query",query],["Case",caseSensitive?"Sensitive":"Ignored"],["Occurrences of the query",String(total)],["Texts with the query",String(hits.length)],
        ["Texts without the query",String(texts-hits.length)],["Order",order],["Rows",rowNote],
        ...(hasRate?[["Rate","Occurrences per "+count(base)+" tokens."] as [string,string]]:[]),
        ...(hasShare?[["Share of occurrences","Fraction of all occurrences of the query in the selected texts."] as [string,string]]:[])];
      const noteDetails=[rowNote+", in "+(state.order.ascending?"ascending":"descending")+" order of "+names[state.order.by].toLowerCase()+".",
        count(total)+" occurrences in "+count(hits.length)+" texts; "+count(texts-hits.length)+" texts without the query.",
        ...resultDp(dp).notes,...(caseSensitive?["Case sensitive."]:[]),...(hasRate?["Rate: occurrences per "+count(base)+" tokens."]:[]),
        ...(hasShare?["Share of occurrences: proportion of all occurrences of the query in the selected texts."]:[])];
      return {caption:"Table 1. Dispersion of "+query,columns:doc?columns:columns.map(c=>c.startsWith("Per ")?base===1000000?"per_million":"per_"+base:slug(c).replace(/-/g,"_")),rows:body,record,noteDetails};
    }};
}
