import type { ConcordanceCollocationResult, ConcordanceCollocateRow } from "../analyse/ipc";
import type { CollocateSettings, CollocateOrder, SearchQuestion } from "../analyse/search/asks";
import { MEASURES, measureName, windowName, undefinedLogRatioNote } from "../analyse/search/measures";
import { wordRowChoices } from "./options";
import { resultDp, count, selectionRecord, slug } from "./record";
import type { ExportSource, Cell, RecordFields } from "./types";

const meanings = {
  g2:"G²: evidence of a difference from the expected co-occurrences.",
  logRatio:"Log ratio: base-two logarithm of the rate inside the windows divided by the rate outside.",
  mi:"MI: base-two logarithm of observed co-occurrences divided by expected co-occurrences.",
  mi3:"MI³: base-two logarithm of cubed observed co-occurrences divided by expected co-occurrences.",
  zScore:"z-score: observed minus expected co-occurrences, divided by the square root of the expected number.",
  tScore:"t-score: observed minus expected co-occurrences, divided by the square root of the observed number.",
};
export function listedCollocates(answer: ConcordanceCollocationResult, order: CollocateOrder): ConcordanceCollocateRow[] {
  if(order.by!=="association") return answer.rows;
  return answer.associationRows;
}

export function collocatesExport(question: SearchQuestion, settings: CollocateSettings, order: CollocateOrder,
  answer: ConcordanceCollocationResult, texts: number, tokens: number, version: number, dp:Parameters<typeof resultDp>[0]=null): ExportSource {
  const listed=listedCollocates(answer,order);
  const measure=measureName(order.measure);
  const orderName=order.by==="nearQuery"?"Co-occurrences":order.by==="corpusFrequency"?"Occurrences in the selected texts":measure;
  const direction=order.direction==="desc"?"descending":"ascending";
  const side=settings.side==="both"?"both sides":settings.side==="left"?"left":"right";
  const window=windowName(settings)+(settings.side==="both"?" on each side":"");
  const eligible=order.by==="association"?answer.associationCandidates:answer.totalCandidates;
  const omitted=eligible>listed.length;
  const restricted=order.by==="association";
  const undefinedRatios=restricted&&order.measure==="logRatio";
  const reach=Math.min(settings.span,5);
  const positions=[...(settings.side!=="right"?Array.from({length:reach},(_,i)=>({side:"left" as const,offset:reach-i})):[]),...(settings.side!=="left"?Array.from({length:reach},(_,i)=>({side:"right" as const,offset:i+1})):[])];
  return {id:"collocates",identity:JSON.stringify([version,question,settings,order,answer.totalCandidates]),
    addressable:question.scope.ids===null&&!question.caseSensitive&&settings.span===5&&settings.side==="both"&&settings.minimumNear===5&&settings.minimumFrequency===5&&!settings.hideStopwords&&order.measure==="g2"&&order.by==="association"&&order.direction==="desc",
    title:question.query+", "+count(listed.length)+" collocates",name:"collocates-"+slug(question.query),rows:wordRowChoices(listed.length),
    mandatory:["Co-occurrences"],dataHelp:"One row for each collocate, without rounding.",columns:[{key:"current",label:measure,checked:true},{key:"other",label:"Other measures",checked:false},{key:"position",label:"Position",checked:false},{key:"frequency",label:"Occurrences in the selected texts",checked:true}],
    async read(options,signal){
      const choice=this.rows[options.kind].find(r=>r.value===options.rows)!;
      const doc=options.kind==="doc", has=(key:string)=>options.columns.has(key);
      const measures=MEASURES.filter(([key])=>key===order.measure?has("current"):has("other"));
      const columns=["Collocate","Co-occurrences",...(has("frequency")?[doc?"Corpus occurrences":"Occurrences"]:[]),...measures.map(([,name])=>name),
        ...(has("position")?positions.map(p=>doc?(p.side==="left"?"L":"R")+p.offset:p.side+"_"+p.offset):[])];
      const body:Cell[][]=[];
      for(const [i,row] of listed.slice(0,choice.count).entries()){
        if(i%1000===0){signal.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,0));}
        const number=(n:number|null, decimals:number):Cell=>n===null?null:doc?n.toLocaleString("en-GB",{minimumFractionDigits:decimals,maximumFractionDigits:decimals}):n;
        const counts=positions.map(p=>row.positionCounts[p.side][p.offset-1]);
        body.push([row.surface,doc?count(row.o11):row.o11,...(has("frequency")?[doc?count(row.collocateFrequency):row.collocateFrequency]:[]),
          ...measures.map(([key])=>number(row[key],key==="g2"?1:2)),
          ...(has("position")?(doc?counts.map(count):counts):[])]);
      }
      const limit=omitted?"The core returns the first "+count(listed.length)+" of "+count(eligible)+" candidates.":"The core returns all "+count(eligible)+" candidates.";
      const record:RecordFields=[...resultDp(dp).record,["Screen","Search, Collocates"],...selectionRecord(question.scope),["Selected texts",String(texts)],["Selected tokens",String(tokens)],
        ["Query",question.query],["Case",question.caseSensitive?"Sensitive":"Ignored"],["Occurrences of the query",String(answer.fNode)],
        ["Window",window],["Side",side],["Minimum co-occurrences",String(settings.minimumNear)],["Minimum frequency",String(settings.minimumFrequency)],
        ["Stopwords",settings.hideStopwords?"Excluded":"Included"],["Measure",measure],["Order",orderName+", "+direction],["Candidates",limit],["Listed collocates",String(listed.length)],
        ["Rows",choice.value==="all"?choice.label+" collocates":choice.label+" of "+count(listed.length)+" collocates"],
        ["Co-occurrences","Tokens within at least one window, counted once; matched query spans excluded."],
        ...(restricted?[["Filter","Association lists include only words more frequent inside the window than outside."+(undefinedRatios?" "+undefinedLogRatioNote:"")] as [string,string]]:[]),
        ...measures.map(([key,name]):[string,string]=>[name,meanings[key].split(": ")[1]]),
        ...(has("position")?[["Position","Occurrences at the nearest of the first five positions on each chosen side."] as [string,string]]:[])];
      const noteDetails=[(choice.value==="all"?"All "+count(choice.count):"The first "+count(choice.count)+" of "+count(listed.length))+" collocates, in "+direction+" order of "+orderName+".",
        count(answer.fNode)+" occurrences of the query; window: "+window+"; minimum "+count(settings.minimumNear)+" co-occurrences and "+count(settings.minimumFrequency)+" occurrences in the selected texts.",
        ...resultDp(dp).notes,...(question.caseSensitive?["Case sensitive."]:[]),...(settings.hideStopwords?["Stopwords excluded."]:[]),...(omitted?[limit]:[]),
        ...(restricted?["Association lists include only words more frequent inside the window than outside."]:[]),
        ...(undefinedRatios?[undefinedLogRatioNote]:[]),
        "Co-occurrences count each token inside the windows once, excluding the matched query spans.",
        ...measures.map(([key])=>meanings[key]),...(has("position")?["Positions: L1 and R1 are the first words to the left and right of the query; the remaining numbers give the distance in words, up to five per side."]:[])];
      return {caption:"Table 1. Collocates of "+question.query,columns:doc?columns:columns.map(c=>slug(c).replace(/-/g,"_")),rows:body,record,noteDetails};
    }};
}
