import { timeValues } from "../analyse/ngrams/figures";
import type { NgramsSummaryResult } from "../../generated/NgramsSummaryResult";
import type { NgramsRatePoint } from "../../generated/NgramsRatePoint";
import type { NgramsPlacesResult } from "../../generated/NgramsPlacesResult";
import type { NgramsTimeResult } from "../../generated/NgramsTimeResult";
import type { NgramsNeighboursResult } from "../../generated/NgramsNeighboursResult";
import type { NgramsSequenceResult } from "../../generated/NgramsSequenceResult";
import type { NgramsQueryForms } from "../../generated/NgramsQueryForms";
import type { NgramsLineItem } from "../../generated/NgramsLineItem";
import type { NgramsTab, Settings } from "../analyse/ngrams/screen";
import type { Scope } from "../analyse/scope/choice";
import type { Reading } from "../analyse/search/reader";
import { fileName, textAttribution } from "../analyse/corpus/format";
import { contextPieces, nodeText, tidy } from "../analyse/search/line-text";
import { withoutLabelMarks } from "../../shared/speaker-labels";
import { count, documentRate, dpNote, selectionRecord, slug } from "./record";
import { wordRowChoices, lineRowChoices, sampleIndices } from "./options";
import type { Cell, ExportSource, RecordFields } from "./types";

const titles:Record<NgramsTab,string>={frequency:"Frequency",dispersion:"Dispersion",time:"Time",neighbours:"Neighbouring words",
  forms:"Forms",concordance:"Concordance",statistics:"Statistics",sequences:"Recurrent sequences"};
const valid=(q:NgramsSummaryResult["queries"][number])=>!q.requiresAnnotation&&!q.invalidReason&&!q.noMatchingSubcorpus;
const label=(kind:string,word:string)=>kind==="word"?word:kind==="endOfSentence"?"end of sentence":kind==="startOfSentence"?"start of sentence":"punctuation";
const bound=(s:NgramsRatePoint,rate:number|null)=>rate===null||s.ratePerMillion===0?null:s.count*rate/s.ratePerMillion;
const orderBy:Record<NgramsTab,string>={frequency:"Selection, then phrase",statistics:"Selection, then phrase",dispersion:"Phrase, then position in the corpus",
  time:"Year, then phrase",neighbours:"Position, then occurrences, descending",forms:"Phrase, then occurrences, descending",concordance:"Phrase, then the selected order",
  sequences:"The selected order of sequences"};
const intervalNote="The 95% intervals reflect variation between texts with tokens.";
type Dataset={columns:string[];rows:Cell[][];notes:string[];record?:RecordFields};
export interface NgramsExportQuestion {
  identity:string; input:string; scope:Scope; settings:Settings; summary:NgramsSummaryResult|null;
  selectedTexts?:number; selectedTokens?:number;
  addressable:boolean;
}
type Load=(signal:AbortSignal,limit:number,doc:boolean)=>Promise<Dataset>;
const completeViews = new Set<NgramsTab>(["frequency","dispersion","time","neighbours","statistics"]);
const dataColumn=(column:string)=>slug(column.replace(/^Per 1,000,000(?=,|$)/,"Per million").replace(/^Per 100,000(?=,|$)/,"Per 100000").replace(/^Per 10,000(?=,|$)/,"Per 10000")).replace(/-/g,"_");
function extent(q:NgramsExportQuestion):RecordFields {
  return q.selectedTexts===undefined||q.selectedTokens===undefined?[]:[["Selected texts",String(q.selectedTexts)],["Selected tokens",String(q.selectedTokens)]];
}
function differentBases(q:NgramsExportQuestion) {
  return extent(q).length?q.summary?.queries.filter(x=>valid(x)&&(x.stats.baseTexts!==q.selectedTexts||x.stats.baseTokens!==q.selectedTokens||x.stats.baseTexts!==x.stats.contributingTexts))??[]:[];
}
function baseNotes(q:NgramsExportQuestion):string[] {
  return differentBases(q).map(x=>x.text+": "+count(x.stats.baseTexts)+" texts"+(x.stats.contributingTexts===x.stats.baseTexts?"":" ("+count(x.stats.contributingTexts)+" with tokens)")+ ", "+count(x.stats.baseTokens)+" tokens.");
}
function completeChoices(total:number) {
  return [{value:"all",label:"All "+count(total),count:total},...wordRowChoices(total).doc.filter(r=>r.count<total)];
}
function orderLine(q:NgramsExportQuestion):string {
  if(q.settings.tab==="neighbours"&&(q.summary?.queries.filter(valid).length??0)>1)
    return "Words with equal or greater shares for the chosen phrase by G², descending; remaining words by G², ascending";
  if(q.settings.tab==="sequences")
    return q.settings.sequenceSort==="dp"?"DP, ascending":q.settings.sequenceSort==="texts"?"Texts, descending":"Occurrences, descending";
  return orderBy[q.settings.tab];
}
function numberText(cell:number,column:string) {
  if(column==="Year")return String(cell);
  if(column.startsWith("Share"))return documentRate(cell*100)+"%";
  if(["Occurrences","Tokens","Texts","Bin","Part"].some(prefix=>column===prefix||column.startsWith(prefix+" ")||column.startsWith(prefix+","))&&!column.endsWith(" low")&&!column.endsWith(" high"))return count(cell);
  return cell<0?"−"+documentRate(-cell):documentRate(cell);
}
function relevantNote(note:string,columns:string[]) {
  if(note===intervalNote)return columns.some(c=>c.includes("95% interval"));
  if(note.startsWith("Expected:"))return columns.includes("Expected");
  if(note.startsWith("Ratio:"))return columns.includes("Ratio to the first");
  if(note.startsWith("MI:"))return columns.includes("MI");
  if(note.startsWith("logDice:"))return columns.includes("logDice");
  if(note.startsWith("Rate:"))return columns.some(c=>c.startsWith("Per "));
  if(note===dpNote)return columns.includes("DP");
  return true;
}

function exportTable(q:NgramsExportQuestion,total:number,load:Load,notes:string[]=[],line=false,docTotal=total):ExportSource {
  const title=titles[q.settings.tab], query=q.input.trim();
  const order=orderLine(q);
  const rowChoices=wordRowChoices(total);
  if(completeViews.has(q.settings.tab))rowChoices.doc=completeChoices(docTotal);
  return {id:line?"ngrams-lines":"ngrams",variant:q.settings.tab,identity:q.identity,addressable:q.addressable,
    title:title+(query?": "+query:""),name:"ngrams-"+slug(title)+(query?"-"+slug(query):""),
    rows:rowChoices,columns:[],mandatory:["Occurrences"],dataHelp:line?"One row for each line, with its full context.":"One row for each result, without rounding.",
    async read(options,signal){
      const choice=this.rows[options.kind].find(r=>r.value===options.rows)!;
      const doc=options.kind==="doc";
      const data=await load(signal,choice.count,doc); signal.throwIfAborted();
      if(data.rows.length!==choice.count)throw Error("The result changed.");
      const available=doc?docTotal:total;
      const unit=available===1?"row":"rows";
      const rowNote=choice.count===available?(available===1?"One row":"All "+count(available)+" rows"):"The first "+count(choice.count)+" of "+count(available)+" "+unit;
      const settings=[...notes,...baseNotes(q)];
      const record:RecordFields=[["Screen","N-grams, "+title],...selectionRecord(q.scope),
        ...extent(q),
        ...(query?[["Query",query] as [string,string]]:[]),
        ...(q.summary?.queries.filter(x=>!valid(x)).map(x=>["Unavailable, "+x.text,x.invalidReason??(x.requiresAnnotation?"Annotation unavailable":"No matching subcorpus")] as [string,string])??[]),
        ...(q.summary?.omittedQueries?[["Queries not counted",String(q.summary.omittedQueries)] as [string,string]]:[]),["Rows",rowNote],["Order",order],...settings.map((v,i)=>["Setting "+(i+1),v] as [string,string]),
        ...differentBases(q).map(x=>["Selection, "+x.text,count(x.stats.baseTexts)+" texts"+(x.stats.contributingTexts===x.stats.baseTexts?"":" ("+count(x.stats.contributingTexts)+" with tokens)")+ ", "+count(x.stats.baseTokens)+" tokens"] as [string,string]),
        ...(data.record??[]),...data.notes.map((v,i)=>["Measure "+(i+1),v] as [string,string])];
      const columns:string[]=[],indices:number[]=[];
      const intervals=new Set<number>();
      for(const [i,column] of data.columns.entries()){
        if(doc&&column.endsWith(" high")&&data.columns[i-1]===column.replace(/ high$/," low"))continue;
        const interval=doc&&column.endsWith(" low")&&data.columns[i+1]===column.replace(/ low$/," high");
        if(doc&&!data.rows.some(row=>row[i]!==null&&row[i]!==""&&(!interval||row[i+1]!==null)))continue;
        if(interval)intervals.add(i);
        indices.push(i);
        columns.push(interval?column.replace(/ low$/," 95% interval"):doc?column:dataColumn(column));
      }
      const display=(cell:Cell,column:string):Cell=>typeof cell!=="number"?cell:numberText(cell,column);
      const rows=doc?data.rows.map(row=>indices.map(i=>{
        const column=data.columns[i];
        if(intervals.has(i))return row[i]===null||row[i+1]===null?null:display(row[i],column)+" to "+display(row[i+1],column);
        return display(row[i],column);
      })):data.rows;
      const caption=q.settings.tab==="time"?"Table 1. Frequency of "+query+" over time":"Table 1. "+title+(query?" of "+query:"");
      return {caption,columns,rows,record,noteDetails:[rowNote+". "+order+".",...settings,...data.notes.filter(note=>!doc||q.settings.tab==="dispersion"||relevantNote(note,columns))]};
    }};
}

function snapshot(q:NgramsExportQuestion,data:Dataset,notes:string[]=[]):ExportSource|null {
  return data.rows.length?exportTable(q,data.rows.length,async(_,limit)=>({...data,rows:data.rows.slice(0,limit)}),notes):null;
}
export function summaryExport(q:NgramsExportQuestion):ExportSource|null {
  const summary=q.summary!;
  const stats=q.settings.tab==="statistics", range=q.settings.measure==="range"&&!stats;
  const ratio=stats&&summary.queries.length>1,pair=stats&&summary.queries.some(q=>q.pair);
  const per=q.settings.per, withRate=per!=="none"&&!range, base=Number(per)/1e6;
  const sections=[{name:summary.multiCorpus?"All corpora":"Whole selection",queries:summary.queries.map(q=>q.stats)},...summary.rows];
  const hasEmpty=sections.some(section=>section.queries.some(s=>s.baseTexts!==s.contributingTexts));
  const columns=["Phrase",summary.multiCorpus?"Corpus":"Subcorpus","Occurrences","Tokens","Texts","Texts with the phrase",...(hasEmpty?["Texts with tokens"]:[]),
    ...(range||stats?["Share of texts"]:[]),...(!range?["Occurrences low","Occurrences high"]:[]),
    ...(withRate?["Per "+count(per),"Rate low","Rate high"]:[]),...(!range?["Expected"]:[]),
    ...(!stats&&summary.queries.length===1?["DP","Random DP"]:[]),...(stats?["DP","Random DP"]:[]),...(ratio?["Ratio to the first","Ratio low","Ratio high"]:[]),...(pair?["Expected pair","MI","logDice"]:[])];
  const rows:Cell[][]=[];
  for(const [idx,section] of sections.entries())for(const [i,s] of section.queries.entries()){
    const query=summary.queries[i];if(!valid(query)||!s.baseTexts)continue;
    const r=query.ratioToFirst,p=query.pair;
    rows.push([query.text,section.name,s.count,s.baseTokens,s.baseTexts,s.texts,...(hasEmpty?[s.contributingTexts]:[]),
      ...(range||stats?[s.texts/s.baseTexts]:[]),...(!range?[bound(s,s.lowPerMillion),bound(s,s.highPerMillion)]:[]),
      ...(withRate?[s.ratePerMillion*base,s.lowPerMillion===null?null:s.lowPerMillion*base,s.highPerMillion===null?null:s.highPerMillion*base]:[]),
      ...(!range?[idx&&query.stats.baseTokens?query.stats.count*s.baseTokens/query.stats.baseTokens:null]:[]),
      ...(!stats&&summary.queries.length===1?[s.dp,s.randomDp]:[]),...(stats?[s.dp,s.randomDp]:[]),...(ratio?[idx?null:r?.ratio??null,idx?null:r?.low??null,idx?null:r?.high??null]:[]),...(pair?[idx?null:p?.expected??null,idx?null:p?.mi??null,idx?null:p?.logDice??null]:[])]);
  }
  const share=summary.shareOfFirst;
  const record:RecordFields=share?[["Share of first phrase",String(share.share)],["Share, 95% lower bound",String(share.low)],["Share, 95% upper bound",String(share.high)]]:[];
  return snapshot(q,{columns,rows,record,notes:[...(!range?[intervalNote,"Expected: occurrences proportional to the tokens of each group."]:["Share of texts: proportion containing the phrase."]),
    ...(withRate?["Rate: occurrences per "+count(per)+" tokens."]:[]),...(!stats&&summary.queries.length===1?[dpNote]:[]),...(stats?[dpNote]:[]),...(ratio?["Ratio: rate of the phrase divided by the rate of the first phrase."]:[]),...(pair?["MI: binary logarithm of observed over expected.","logDice: 14 plus the binary logarithm of the Dice coefficient."]:[])]},
    [...(range?["Measure: share of texts."]:[]),...(share?["The first phrase accounts for "+(share.share*100).toPrecision(3)+"% of their combined occurrences (95% interval: "+(share.low*100).toPrecision(3)+"% to "+(share.high*100).toPrecision(3)+"%)."]:[])]);
}

export function placesExport(q:NgramsExportQuestion,ask:()=>Promise<NgramsPlacesResult>):ExportSource|null {
  const summary=q.summary!;
  const active=summary.queries.filter(valid);
  if(!active.length)return null;
  return exportTable(q,active.length*1000,async(signal,limit,doc)=>{
    const data=await ask();signal.throwIfAborted();
    if(data.bins!==1000||data.series.length!==summary.queries.length||data.series.some(series=>series.length!==1000))throw Error("The dispersion changed.");
    const bins=doc?20:1000, step=1000/bins;
    const rows:Cell[][]=data.series.flatMap((series,i)=>!valid(summary.queries[i])?[]:Array.from({length:bins},(_,j)=>[
      summary.queries[i].text,j+1,j/bins,(j+1)/bins,series.slice(j*step,(j+1)*step).reduce((sum,n)=>sum+n,0),
      data.parts.filter(p=>p.from<(j+1)/bins&&p.to>j/bins).map(p=>p.name).join("; ")]));
    const totals=active.map(x=>x.text+": "+count(x.stats.count)+" occurrences"+(x.stats.dp===null?"":", DP "+documentRate(x.stats.dp)+(x.stats.randomDp===null?"":", random DP "+documentRate(x.stats.randomDp)))+".");
    return {columns:["Phrase","Bin","From","To","Occurrences","Subcorpus"],rows:rows.slice(0,limit),
      notes:[bins+" equal parts of the corpus tokens.",...totals,...(active.some(x=>x.stats.dp!==null)?[dpNote]:[])],
      record:[...data.parts.map(p=>["Boundary, "+p.name,p.from+" to "+p.to] as [string,string]),
        ...active.flatMap(x=>[["Total occurrences, "+x.text,String(x.stats.count)],...(x.stats.dp===null?[]:[["DP, "+x.text,String(x.stats.dp)],...(x.stats.randomDp===null?[]:[["Random DP, "+x.text,String(x.stats.randomDp)]])])] as RecordFields)]};
  },[],false,active.length*20);
}

export function timeExport(q:NgramsExportQuestion,data:NgramsTimeResult):ExportSource|null {
  const {per,smoothing}=q.settings, rate=per!=="none";
  const series=timeValues(q.summary!,data,smoothing,per);
  const hasEmpty=data.bins.some(bin=>bin.baseTexts.some((n,i)=>n!==bin.contributingTexts[i]));
  const rows:Cell[][]=[];
  for(const [j,bin] of data.bins.entries())for(const [i,query] of q.summary!.queries.entries()){
    if(!valid(query)||!bin.baseTokens[i])continue;
    const value=bin.counts[i],place=series[i][j];
    const low=place?.interval?place.low:null,high=place?.interval?place.high:null;
    rows.push([query.text,bin.year,value,bin.baseTokens[i],bin.tokens,bin.texts[i],bin.baseTexts[i],...(hasEmpty?[bin.contributingTexts[i]]:[]),
      ...(rate?[place?.value??null,low,high]:[low,high,place?.expected??null])]);

  }
  return snapshot(q,{columns:["Phrase","Year","Occurrences","Tokens in selection","Tokens in period","Texts with the phrase","Texts",...(hasEmpty?["Texts with tokens"]:[]),
    ...(rate?["Per "+count(per),"Rate low","Rate high"]:["Occurrences low","Occurrences high","Expected"])],rows,
    notes:[intervalNote,...(rate?["Rate: occurrences per "+count(per)+" tokens. Periods with fewer than 1,500 selected tokens have no plotted rate."]:["Expected: occurrences proportional to the tokens of each period."])],
    record:[["Undated texts",String(data.undatedTexts)]]},["Period: "+data.periodYears+" years.",...(rate&&smoothing?["Smoothing: "+smoothing+" neighbouring periods on each side, weighted by tokens."]:[])]);
}

export function neighboursExport(q:NgramsExportQuestion,data:NgramsNeighboursResult):ExportSource|null {
  const active=q.summary!.queries.filter(valid);
  const {after,wide,bars,focus}=q.settings;
  const single=active.length===1;
  const columns=single?["Position","Word","Occurrences","Texts"]:["Word","Occurrences, "+q.summary!.queries[focus].text,"Occurrences, other phrases","Texts","Share, "+q.summary!.queries[focus].text,"Share, other phrases",...(bars==="share"?[]:bars==="g2"?["G²"]:["Log ratio"])];
  const rows:Cell[][]=single?[...data.before.map(w=>["Before",label(w.kind,w.word),w.count,w.texts]),...data.after.map(w=>["After",label(w.kind,w.word),w.count,w.texts])]:
    data.words.map(w=>[label(w.kind,w.word),w.focusCount,w.otherCount,w.texts,w.focusShare,w.otherShare,...(bars==="share"?[]:bars==="g2"?[w.g2]:[w.logRatio])]);
  return snapshot(q,{columns,rows,notes:single?[]:["Shares use occurrences of each phrase as the denominator.",...(bars==="g2"?["G² measures how the occurrence shares differ."]:bars==="ratio"?["Log ratio: binary logarithm of the ratio of the shares."]:[])]},
    [wide?"Words within five tokens, excluding stopwords; one count per occurrence of the phrase.":"Adjacent token, punctuation or sentence boundary.",...(!single?[after?"After the phrase.":"Before the phrase.","Compared with: "+active.filter(p=>p!==q.summary!.queries[focus]).map(p=>p.text).join(", ") + "."]:[])]);
}

export function sequencesExport(q:NgramsExportQuestion,first:NgramsSequenceResult,ask:(offset:number,limit:number)=>Promise<NgramsSequenceResult>):ExportSource {
  const per=q.settings.per,withRate=per!=="none";
  return exportTable({...q,selectedTexts:first.selectedTexts,selectedTokens:first.selectedTokens},first.totalSequences,async(signal,limit)=>{
    const rows:Cell[][]=[];
    for(let offset=0;offset<limit;offset+=500){
      signal.throwIfAborted();const page=await ask(offset,Math.min(500,limit-offset));signal.throwIfAborted();
      if(page.totalSequences!==first.totalSequences||page.offset!==offset)throw Error("The sequences changed.");
      rows.push(...page.rows.map(r=>[r.text,r.count,r.texts,r.dp,r.randomDp,...r.groupCounts.flatMap((n,i)=>[n,...(withRate?[first.groupTokens[i]?n/first.groupTokens[i]*Number(per):null]:[])])]));
    }
    return {columns:["Sequence","Occurrences","Texts","DP","Random DP",...first.groups.flatMap(g=>["Occurrences, "+g,...(withRate?["Per "+count(per)+", "+g]:[])])],rows,
      notes:[dpNote,...(withRate?["Rate: occurrences per "+count(per)+" tokens."]:[])],record:first.groups.map((g,i)=>["Tokens, "+g,String(first.groupTokens[i])])};
  },["Length: "+q.settings.length+" words.","Minimum: occurrences in at least "+q.settings.minimum+" texts.",q.settings.stop?"Sequences of stopwords retained.":"Sequences of stopwords excluded."]);
}

export function formsExport(q:NgramsExportQuestion,forms:NgramsQueryForms[],ask:(offset:number,limit:number)=>Promise<NgramsQueryForms[]>):ExportSource|null {
  const total=forms.reduce((n,f,i)=>n+(valid(q.summary!.queries[i])?f.totalForms:0),0);
  return total?exportTable(q,total,async(signal,limit)=>{
    const rows:Cell[][]=[];
    for(const [i,form] of forms.entries()){
      if(!valid(q.summary!.queries[i]))continue;
      for(let offset=0;offset<form.totalForms&&rows.length<limit;offset+=500){
        signal.throwIfAborted();const page=(await ask(offset,Math.min(500,limit-rows.length)))[i];signal.throwIfAborted();
        if(page.totalForms!==form.totalForms)throw Error("The forms changed.");
        rows.push(...page.rows.map(r=>[q.summary!.queries[i].text,r.text,r.count,r.texts]));
      }
    }
    return {columns:["Phrase","Form","Occurrences","Texts"],rows,notes:["Forms: sequences of words found by each phrase."]};
  }):null;
}

export interface LineRequest {
  index:number; title:string; total:number;
  ask(offset:number,limit:number):Promise<{totalLines:number;offset:number;rows:NgramsLineItem[]}>;
}
export function ngramLinesExport(q:NgramsExportQuestion,requests:LineRequest[],attribution?:(item:NgramsLineItem)=>Reading["source"]):ExportSource|null {
  const total=requests.reduce((n,r)=>n+r.total,0);
  if(!total)return null;
  const sort=q.settings.sort==="order"?"Corpus order":"First, second and third words to the "+q.settings.sort;
  const several=requests.length>1;
  const order=several?"Phrase, then "+sort.toLowerCase():sort;
  const source=exportTable(q,total,async()=>{throw Error("The concordance is unavailable.");},[],true);
  source.rows=lineRowChoices(total);
  if(several&&total>10)source.rows.doc[0]={value:"10",label:"First 10 of each phrase",count:requests.reduce((n,r)=>n+Math.min(10,r.total),0)};
  source.mandatory=[];source.columns=[{key:"source",label:"Source of each line",checked:true},{key:"gap",label:"Blank in place of the query",checked:false,kind:"doc"}];
  source.read=async function(options,signal){
    const choice=this.rows[options.kind].find(r=>r.value===options.rows)!;
    const doc=options.kind==="doc",sources=options.columns.has("source");
    const columns=["Line","Left","Node","Right",...(!doc?["Phrase"]:[]),...(sources?["Corpus","Text","Subcorpus"]:[]),"Licence","Credit","Source address"];
    const rows:Cell[][]=[];
    const sampled=choice.value==="sample"?sampleIndices(total,choice.count,options.seed):null;
    let start=0;
    for(const request of requests){
      const indices=sampled?sampled.filter(i=>i>=start&&i<start+request.total).map(i=>i-start):
        Array.from({length:doc&&several&&choice.value==="10"?Math.min(request.total,10):Math.min(request.total,choice.count-rows.length)},(_,i)=>i);
      const wanted=new Set(indices);
      for(const offset of new Set(indices.map(i=>Math.floor(i/500)*500))){
        signal.throwIfAborted();const page=await request.ask(offset,500);signal.throwIfAborted();
        if(page.totalLines!==request.total||page.offset!==offset)throw Error("The concordance changed.");
        for(const [i,item] of page.rows.entries()){
          if(!wanted.has(offset+i))continue;
          const row=item.row,source=attribution?.(item),credit=source?.credit??textAttribution(row.sourcePath);
          const style={keys:[],caseSensitive:false,words:doc?options.context:0,filter:null};
          const context=(side:"left"|"right")=>{const text=contextPieces(side,row,style).map(p=>p.text).join("").trim();return doc?text:withoutLabelMarks(text);};
          rows.push([rows.length+1,context("left"),doc?tidy(row.nodeText??row.node):nodeText(row),context("right"),...(!doc?[request.title]:[]),
            ...(sources?[source?.project??item.corpusName,source?.title??fileName(row.sourcePath),item.subcorpus]:[]),
            credit?.licence??"",credit?.credit??"",credit?.link??""]);
        }
      }
      start+=request.total;
    }
    if(rows.length!==choice.count)throw Error("The selected lines are unavailable.");
    const shown=sampled?"A random sample of "+count(choice.count)+" of "+count(total)+" occurrences, seed "+options.seed:choice.value==="all"?"All "+count(total)+" occurrences":several&&doc?"The first 10 occurrences of each phrase ("+count(choice.count)+" of "+count(total)+" occurrences in total)":"The first "+count(choice.count)+" of "+count(total)+" occurrences";
    return {caption:q.input,columns:doc?columns:columns.map(c=>slug(c).replace(/-/g,"_")),rows,concordance:true,speakerLabels:doc,blankNode:doc&&options.columns.has("gap"),
      record:[["Screen","N-grams, Concordance"],...selectionRecord(q.scope),
        ...differentBases(q).map(x=>["Selection, "+x.text,count(x.stats.baseTexts)+" texts"+(x.stats.contributingTexts===x.stats.baseTexts?"":" ("+count(x.stats.contributingTexts)+" with tokens)")+ ", "+count(x.stats.baseTokens)+" tokens"] as [string,string]),
        ...extent(q),["Query",q.input],["Order",order],["Rows",shown],...(sampled?[["Sample seed",String(options.seed)] as [string,string]]:[]),["Context",doc?options.context+" words on each side":"Full context (20 tokens on each side)"]],
      noteDetails:[shown+", "+(several?"sorted by phrase, then "+(q.settings.sort==="order"?"in corpus order":"by the "+sort.toLowerCase()):q.settings.sort==="order"?"in corpus order":"sorted by the "+sort.toLowerCase())+".",...baseNotes(q),...(options.context!==10&&doc?["Context: "+options.context+" words on each side."]:[]),...(doc&&options.columns.has("gap")?["The query is blanked in each line."]:[])]};
  };
  return source;
}
