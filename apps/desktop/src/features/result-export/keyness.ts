import type { KeynessResult } from "../analyse/ipc";
import type { KeynessRow } from "../../generated/KeynessRow";
import { side, proportional, rateLabel, type RatioKind, type RateChoice } from "../analyse/keyness/figures";
import type { Cell, ExportSource, RecordFields } from "./types";
import { slug, dpMeaning, dpNote, documentRate } from "./record";

export interface KeyExportQuestion {
  identity: string;
  addressable: boolean;
  result: KeynessResult;
  rows: readonly KeynessRow[];
  marked: readonly KeynessRow[];
  labels: readonly [string,string];
  ratio: RatioKind;
  rate: RateChoice;
  settings: RecordFields;
}

export function ratioValues(row: KeynessRow, kind: RatioKind): [number|null,number|null,number|null] {
  return kind==="shrunken"
    ? [row.shrunken,row.shrunkenLow,row.shrunkenHigh].map(x=>x===null?null:2**x) as [number|null,number|null,number|null]
    : [row.ratio,row.low,row.high];
}

export function documentRatio(row: KeynessRow, kind: RatioKind): [number|null,number|null,number|null] {
  const [v,lo,hi]=ratioValues(row,kind);
  return v!==null&&v<1 ? [1/v,hi===null?null:1/hi,lo===null?null:1/lo] : [v,lo,hi];
}

export const comparisonMissing = (row:KeynessRow): boolean => row.low===null || row.high===null;
export const exportP = (row:KeynessRow): number|null => comparisonMissing(row)?null:row.adjustedP;

export function keynessExport(q:KeyExportQuestion): ExportSource {
  const {result, rows, marked,labels,ratio,rate}=q;
  const [a,b]=labels;
  const doc=marked.length?marked:rows;
  const whole=(n:number)=>n.toLocaleString("en-GB");
  return {
    id:"key",identity:q.identity,addressable:q.addressable,
    title:a+" against "+b+", "+(result.testAvailable?whole(marked.length)+" key words among ":"")+whole(rows.length)+(result.testAvailable?"":" words compared"),
    name:"key-words-"+slug(a)+"-"+slug(b),
    rows:{
      doc:[...new Set([Math.min(10,doc.length),Math.min(16,doc.length)])].map(n=>({value:String(n),label:"First "+whole(n),count:n})),
      data:[{value:"all",label:"All "+whole(rows.length)+" words compared",count:rows.length},
        ...(result.testAvailable?[{value:"marked",label:"The "+whole(marked.length)+" key words",count:marked.length}]:[])],
    },
    columns:[
      {key:"ratio",label:"Ratio, with its 95% interval",checked:true},
      {key:"evidence",label:"Evidence",checked:false},
      {key:"p",label:"Adjusted p-value",checked:true},
      {key:"texts",label:"Texts",checked:true},
      {key:"dp",label:"DP",checked:false},
      {key:"rate",label:rate==="none"?"Rate per million":"Rate "+rateLabel(rate),checked:rate!=="none"},
    ],
    async read(options,signal){
      const data=options.kind==="data";
      const chosen=this.rows[options.kind].find(r=>r.value===options.rows)!;
      const source=data?(chosen.value==="marked"?marked:rows):doc;
      const selected=source.slice(0,chosen.count);
      const moreIn=(row:KeynessRow)=>{
        const [v]=ratioValues(row,ratio);
        const dir=data||v===null?side(row):v>1?"a":v<1?"b":"neutral";
        return dir==="a"?a:dir==="b"?b:"";
      };
      const uniform = !data && selected.length>0 && moreIn(selected[0])!=="" && selected.every(row=>moreIn(row)===moreIn(selected[0])) ? moreIn(selected[0]) : null;
      const columns=["Word",...(data?["Key word","More in"]:uniform?[]:["More frequent in"]),a,b];
      const has=(c:string)=>options.columns.has(c);
      if(has("ratio"))columns.push(ratio==="shrunken"?"Shrunken ratio":"Ratio",...(data?["Ratio low","Ratio high"]:["95% interval"]));
      if(has("evidence"))columns.push("Evidence");
      if(has("p"))columns.push("Adjusted p-value");
      if(has("texts"))columns.push("Texts, "+a,"Texts, "+b);
      if(has("dp"))columns.push("DP, "+a,"Random DP, "+a,"DP, "+b,"Random DP, "+b);
      const base=rate==="none"?1000000:Number(rate);
      if(has("rate"))columns.push("Per "+whole(base)+", "+a,"Per "+whole(base)+", "+b);
      const body:Cell[][]=[];
      const three = new Intl.NumberFormat("en-GB",{minimumSignificantDigits:3,maximumSignificantDigits:3});
      const interval=(low:number|null,high:number|null):string|null=>low===null||high===null?null:three.format(low)+" to "+three.format(high);
      for(const [i,row] of selected.entries()){
        if(i%1000===0){signal.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,0));}

        const integer=(n:number):Cell=>data?n:n.toLocaleString("en-GB");
        const display=(n:number|null):Cell=>n===null?null:data?n:String(Number(n.toPrecision(3)));
        const cells:Cell[]=[row.word,...(data?[result.testAvailable?row.isKey:null,moreIn(row)]:uniform?[]:[moreIn(row)]),integer(row.a.occurrences),integer(row.b.occurrences)];
        const [v,lo,hi]=data?ratioValues(row,ratio):documentRatio(row,ratio);
        if(has("ratio"))cells.push(data?v:v===null?null:three.format(v),...(data?[lo,hi]:[interval(lo,hi)]));
        if(has("evidence"))cells.push(display(row.evidence));
        if(has("p")){
          const p=exportP(row);
          cells.push(data||p===null?p:p<0.001?"< 0.001":p.toFixed(3));
        }
        if(has("texts"))cells.push(integer(row.a.texts),integer(row.b.texts));
        if(has("dp"))cells.push(display(row.a.dp),display(row.a.randomDp),display(row.b.dp),display(row.b.randomDp));
        if(has("rate")){
          const values=[proportional(row.a.occurrences,result.a.tokens,base),proportional(row.b.occurrences,result.b.tokens,base)];
          cells.push(...values.map(value=>value===null||data?value:documentRate(value)));
        }
        body.push(cells);
      }
      const missing = result.rows.filter(comparisonMissing).length;
      const unavailable = missing===1?"One word has no rate comparison. It counts as not marked.":whole(missing)+" words have no rate comparison. They count as not marked.";
      const ratioMeaning = data ? (ratio==="shrunken"?"Shrunken":"Observed")+"; rate in "+a+" divided by rate in "+b
        : (ratio==="shrunken"?"Shrunken ratio: ":"Ratio: ")+(uniform?"rate in "+uniform+" divided by rate in "+(uniform===a?b:a):"higher rate divided by lower rate")+".";
      const record:RecordFields=[
        ["Screen","Keyness, Key words"],
        ["Groups",a+": "+whole(result.a.texts)+" texts, "+whole(result.a.tokens)+" tokens; "+b+": "+whole(result.b.texts)+" texts, "+whole(result.b.tokens)+" tokens"],
        ["Contributing texts",whole(result.a.contributingTexts)+" / "+whole(result.b.contributingTexts)],
        ...q.settings,
        ["Words compared",String(result.wordsCompared)],
        ["Test","Negative binomial likelihood ratio and comparison of rates between texts; larger p-value, adjusted by Benjamini and Hochberg, limit 0.01."],
        ["Marks",result.testAvailable?"Available within tested limits.":"Not available: the group sizes fall outside the tested limits."],
        ["Rows",data?chosen.label:chosen.label+" of "+whole(source.length)+(marked.length?" key words":" words compared")],
        ["Unavailable rate comparisons",unavailable],
        ["Ratio",ratioMeaning],
      ];
      if(has("dp"))record.push(["DP",dpMeaning]);
      if(has("rate"))record.push(["Rate","Per "+base+" tokens"]);
      const key=(s:string)=>slug(s).replace(/-/g,"_");
      const dataHeaders=["word","key_word","more_in","occurrences_"+key(a),"occurrences_"+key(b)];
      if(has("ratio"))dataHeaders.push(ratio==="shrunken"?"shrunken_ratio":"ratio","ratio_low","ratio_high");
      if(has("evidence"))dataHeaders.push("evidence");
      if(has("p"))dataHeaders.push("p_adjusted");
      if(has("texts"))dataHeaders.push("texts_"+key(a),"texts_"+key(b));
      if(has("dp"))dataHeaders.push("dp_"+key(a),"random_dp_"+key(a),"dp_"+key(b),"random_dp_"+key(b));
      if(has("rate"))dataHeaders.push("per_"+base+"_"+key(a),"per_"+base+"_"+key(b));
      const settings = new Map(q.settings);
      const order=settings.get("Order")??"Evidence, descending";
      const usualOrder=order.endsWith(", descending")?"in descending order of "+order.slice(0,-12).toLowerCase():order.endsWith(", ascending")?"in ascending order of "+order.slice(0,-11).toLowerCase():"ordered by "+order;
      const noteDetails = ["The first "+whole(selected.length)+" of "+whole(source.length)+(marked.length?" key words":" words compared")+", "+usualOrder+".",
        ...(settings.get("Include")!=="Alphabetic"?["Include: "+settings.get("Include")+"."]:[]),
        ...(settings.get("Stopwords")==="Excluded"?["Stopwords excluded."]:[]),
        "Minimum occurrences: at least 20 in total across at least five distinct texts in the two groups combined.",
        "Columns with group names give occurrences.",
        ...(has("ratio")?[ratioMeaning,"The 95% interval reflects variation between texts.",...(ratio==="shrunken"?["The shrunken ratio is pulled towards 1 in proportion to its uncertainty."]:[])]:[]),
        ...(has("evidence")?["Evidence: twice the difference of the log likelihoods of the negative binomial model."]:[]),
        ...(has("p")?["The larger of the two p-values is adjusted by the method of Benjamini and Hochberg; marks require a value below 0.01, occurrences in both groups and no disagreement in direction."]:[]),
        ...(has("texts")?["Texts: number of texts containing the word."]:[]),
        ...(has("dp")?[dpNote]:[]),
        ...(has("rate")?["Rate: occurrences per "+whole(base)+" tokens."]:[]),
        ...(selected.some(comparisonMissing)?[selected.filter(comparisonMissing).length===1?"One word in the table has no rate comparison. It counts as not marked.":whole(selected.filter(comparisonMissing).length)+" words in the table have no rate comparison. They count as not marked."]:[]),
        ...(!result.testAvailable?["Marks are not available outside the tested limits."]:[])];
      const caption="Table 1. "+(marked.length?"Key words":"Words compared")+", "+a+" against "+b+(uniform?(selected.length===1?". The word is more frequent in ":". All "+whole(selected.length)+" are more frequent in ")+uniform:"");
      return {caption,columns:data?dataHeaders:columns,rows:body,record,noteDetails};
    },
  };
}
