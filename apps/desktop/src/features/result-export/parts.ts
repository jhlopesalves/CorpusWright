import type { Comparison } from "../analyse/keyness/parts-page";
import type { KeynessPartsResult } from "../../generated/KeynessPartsResult";
import { partOfSpeech, rateName, type RateChoice } from "../analyse/words/names";
import { nearUnitRatio } from "../analyse/corpus/format";
import { count, documentRate, slug } from "./record";
import type { Cell, ExportSource, RecordFields } from "./types";

export function partsExport(comparison: Comparison, result: KeynessPartsResult, view: "differences"|"table", rate: RateChoice, version: number): ExportSource {
  const [a,b]=comparison.names;
  const total=result.rows.length;
  const base=rate==="none"?1000000:Number(rate);
  const whole=(n:number)=>count(n);
  const display=(v:number)=>v<0?"−"+documentRate(-v):documentRate(v);
  const ratioDisplay=(v:number)=>nearUnitRatio(v)??display(v);
  return {
    id:"parts",identity:JSON.stringify([version,comparison.query,view,rate]),title:a+" against "+b+", "+whole(total)+" parts of speech",
    name:"key-parts-of-speech-"+slug(a)+"-"+slug(b),addressable:!comparison.customA&&view==="differences"&&rate==="none",
    rows:{doc:[{value:"all",label:"All "+whole(total),count:total}],data:[{value:"all",label:"All "+whole(total),count:total}]},
    columns:[{key:"difference",label:"Difference",checked:true},{key:"ratio",label:"Ratio, with its 95% interval",checked:true},
      {key:"p",label:"Adjusted p-value",checked:true},{key:"rate",label:rate==="none"?"Rate per million":"Rate "+rateName(rate),checked:rate!=="none"}],
    dataHelp:"One row for each part of speech, without rounding.",
    async read(options,signal){
      signal.throwIfAborted();
      const doc=options.kind==="doc", has=(key:string)=>options.columns.has(key);
      const columns=["Part of speech","More frequent in","Occurrences, "+a,"Occurrences, "+b,
        ...(has("difference")?["Expected","Difference",...(doc?["Ratio interval on difference scale"]:["Difference low","Difference high"])]:[]),
        ...(has("ratio")?["Ratio",...(doc?["95% ratio interval"]:["Ratio low","Ratio high"])]:[]),
        ...(has("p")?["Adjusted p-value"]:[]),"Key part of speech",
        ...(!doc?["Marks available","Inferential comparison available","Comparison unavailable reason"]:[]),
        ...(has("rate")?["Per "+whole(base)+", "+a,"Per "+whole(base)+", "+b]:[])];
      const n=(v:number|null):Cell=>v===null?null:doc?display(v):v;
      const integer=(v:number):Cell=>doc?whole(v):v;
      const interval=(lo:number|null,hi:number|null,format=display):Cell[]=>doc?[lo===null||hi===null?null:format(lo)+" to "+format(hi)]:[lo,hi];
      const rows=result.rows.map(row=>{
        const turn=doc&&row.ratio!==null&&row.ratio<1;
        const ratio=row.ratio===null?null:turn?1/row.ratio:row.ratio;
        const lo=turn&&row.high!==null?1/row.high:row.low,hi=turn&&row.low!==null?1/row.low:row.high;
        return [partOfSpeech(row.upos),row.difference>0?a:row.difference<0?b:"",
          integer(row.a),integer(row.b),
          ...(has("difference")?[n(row.expected),n(row.difference),...interval(row.differenceLow,row.differenceHigh)]:[]),
          ...(has("ratio")?[ratio===null?null:doc?ratioDisplay(ratio):ratio,...interval(lo,hi,ratioDisplay)]:[]),
          ...(has("p")?[row.adjustedP===null?null:doc?row.adjustedP<0.001?"< 0.001":row.adjustedP.toFixed(3):row.adjustedP]:[]),
          !result.testAvailable ? (doc ? "Not available" : null) : doc?(row.isKey?"Yes":"No"):row.isKey,
          ...(!doc?[result.testAvailable,row.adjustedP!==null,row.comparisonUnavailable]:[]),
          ...(has("rate")?[result.a.tokens?doc?documentRate(row.a/result.a.tokens*base):row.a/result.a.tokens*base:null,
            result.b.tokens?doc?documentRate(row.b/result.b.tokens*base):row.b/result.b.tokens*base:null]:[])];
      });
      const describe=(name:string,group:KeynessPartsResult["a"])=>name+": "+whole(group.texts)+" texts"+
        (group.texts===group.contributingTexts?"":" ("+whole(group.contributingTexts)+" with annotated parts)")+ ", "+whole(group.tokens)+" annotated parts";
      const groups=describe(a,result.a)+"; "+describe(b,result.b);
      const marking=result.testAvailable?"Marks require a value below 0.01.":"Marks are unavailable pending validation.";
      const untested=result.rows.filter(row=>row.adjustedP===null);
      const unavailable=untested.length===1?partOfSpeech(untested[0].upos)+" has no inferential rate comparison.":untested.length?whole(untested.length)+" parts of speech have no inferential rate comparison.":null;
      const explanations=[
        "Each annotated part of a contraction counts separately.",
        ...(has("difference")?["Expected: at the rate of "+b+". Difference: occurrences in "+a+" minus those expected."]:[]),
        ...(has("ratio")?[doc?"Ratio: higher rate divided by lower rate.":"Ratio: rate in "+a+" divided by the rate in "+b+"."]:[]),
        ...(has("ratio")||has("difference")?["The 95% ratio intervals reflect variation between texts."]:[]),
        ...(has("difference")?["The bounds on the difference scale use the observed first-group count."]:[]),
        ...(has("p")?["Adjusted p-values: comparison of rates between texts, adjusted by Benjamini and Hochberg."]:[]),
        ...(has("rate")?["Rate: occurrences per "+whole(base)+" annotated parts."]:[])];
      const record:RecordFields=[["Screen","Keyness, Key parts of speech, "+(view==="table"?"Table":"Differences")],["Groups",groups],
        ["Order","Difference, descending"],["Rows","All "+whole(total)+" parts of speech"],["Compared",String(result.compared)],
        ["Test","Comparison of rates between texts; adjustment by Benjamini and Hochberg."],["Marking",marking],["Contributing texts",whole(result.a.contributingTexts)+" / "+whole(result.b.contributingTexts)],
        ...(comparison.customA?[["Group A text numbers",comparison.query.a.ids.map(i=>i+1).join(", ")] as [string,string]]:[]),
        ["Minimum occurrences","At least 20 in total across at least five distinct texts in the two groups combined"],
        ...(unavailable?[["Without an inferential rate comparison",String(untested.length)] as [string,string]]:[]),
        ...explanations.map((v,i)=>["Measure "+(i+1),v] as [string,string]),...(unavailable?[["Marks",unavailable] as [string,string]]:[])];
      const kept=columns.map((_,i)=>i).filter(i=>!doc||rows.some(r=>r[i]!==null&&r[i]!==""));
      const visible=kept.map(i=>columns[i]);
      const note=explanations.filter(v=>!doc||
        (!v.startsWith("Ratio:")||visible.includes("Ratio"))&&
        (!v.startsWith("The 95%")||visible.some(c=>c.includes("interval"))) &&
        (!v.startsWith("The bounds")||visible.includes("Ratio interval on difference scale")) &&
        (!v.startsWith("Adjusted p-values:")||visible.includes("Adjusted p-value")));
      const name=(c:string)=>slug(c.replace(/^Per 1,000,000(?=,|$)/,"Per million").replace(/^Per 100,000(?=,|$)/,"Per 100000").replace(/^Per 10,000(?=,|$)/,"Per 10000")).replace(/-/g,"_");
      return {caption:"Table 1. Key parts of speech, "+a+" against "+b,columns:doc?visible:columns.map(name),rows:doc?rows.map(r=>kept.map(i=>r[i])):rows,record,
        noteDetails:["All "+whole(total)+" parts of speech, in descending order of difference.",...note,marking,...(unavailable?[unavailable]:[])]};
    }
  };
}
