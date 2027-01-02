import { expect,it } from "vitest";
import { summaryExport,timeExport,placesExport,formsExport,sequencesExport,ngramLinesExport,neighboursExport,type NgramsExportQuestion } from "../../src/features/result-export/ngrams";
import { WHOLE_CORPUS } from "../../src/features/analyse/scope/choice";
import type { Settings } from "../../src/features/analyse/ngrams/screen";
import type { NgramsSummaryResult } from "../../src/generated/NgramsSummaryResult";
const point={count:7,texts:2,baseTexts:3,contributingTexts:3,baseTokens:1000,ratePerMillion:7000,lowPerMillion:3000,highPerMillion:9000,dp:.26, randomDp: 0.1};
const summary:NgramsSummaryResult={segments:[],omittedQueries:0,multiCorpus:false,datesComparable:true,selectedTexts:3,selectedTokens:1000,shareOfFirst:null,rows:[],queries:[{text:"sort of",invalidReason:null,requiresAnnotation:false,noMatchingSubcorpus:false,usesLemma:false,stats:point,ratioToFirst:null,pair:null}]};
const settings:Settings={tab:"frequency",measure:"occurrences",per:"none",after:true,wide:true,focus:0,bars:"share",period:10,smoothing:0,sort:"order",length:3,minimum:5,stop:false,sequenceSort:"count"};
const question=(tab:Settings["tab"],changes:Partial<Settings>={}):NgramsExportQuestion=>({identity:"test",scope:WHOLE_CORPUS,selectedTexts:3,selectedTokens:1000,input:"sort of",summary,settings:{...settings,tab,...changes},addressable:false});
const signal=new AbortController().signal;
const all={kind:"data" as const,format:"xlsx" as const,rows:"all",context:10,seed:1,columns:new Set<string>()};
it("preserves the bounds, count and missing ratio, with rates only when chosen",async()=>{
 const frequency=await summaryExport(question("frequency"))!.read(all,signal);
 expect(frequency.rows[0]).toEqual(["sort of","Whole selection",7,1000,3,2,3,9,null,.26,.1]);
 expect(frequency.columns).not.toContain("per_million");
 const statistics=await summaryExport(question("statistics",{per:"10000"}))!.read(all,signal);
 expect(statistics.rows[0].slice(-2)).toEqual([.26,.1]);
 expect(statistics.rows[0][9]).toBe(70);
});
it("exports the dispersion bins and leaves an absent time interval empty",async()=>{
 const bins=Array.from({length:1000},(_,i)=>i===0?3:i===50?4:0);
 const source=placesExport(question("dispersion"),async()=>({bins:1000,parts:[{name:"Letters",from:0,to:1}],series:[bins]}))!;
 const places=await source.read(all,signal);
 expect(places.rows.map(row=>row[4])).toEqual(bins);
 const doc=await source.read({...all,kind:"doc",format:"docx"},signal);
 expect(doc.rows.map(row=>row[4])).toEqual(["3","4",...Array(18).fill("0")]);
 expect(doc.columns).not.toContain("DP");
 expect(doc.columns).not.toContain("Total occurrences");
 const time={periodYears:10,undatedTexts:0,bins:[{year:1900,tokens:2000,counts:[7],baseTokens:[2000],baseTexts:[3],contributingTexts:[3],texts:[2],intervalFactors:[null]}]};
 const result=await timeExport(question("time"),time)!.read(all,signal);
 expect(result.rows[0].slice(-3)).toEqual([null,null,7]);
 const rate=await timeExport(question("time",{per:"10000",smoothing:1}),time)!.read(all,signal);
 expect(rate.rows[0].slice(-3)).toEqual([35,null,null]);
});
it("exports neighbours in the displayed order, including boundary labels",async()=>{
 const result=await neighboursExport(question("neighbours"),{before:[{kind:"word",word:"one",count:2,texts:1}],after:[{kind:"endOfSentence",word:"",count:1,texts:1}],focusTotal:0,otherTotal:0,words:[]})!.read(all,signal);
 expect(result.rows).toEqual([["Before","one",2,1],["After","end of sentence",1,1]]);
});
it("reads every page of recurrent sequences and forms instead of the visible page",async()=>{
 const forms=Array.from({length:502},(_,i)=>({text:"form "+i,count:1,texts:1}));
 const read=await formsExport(question("forms"),[{rows:forms.slice(0,24),totalForms:502}],async(offset,limit)=>[{rows:forms.slice(offset,offset+limit),totalForms:502}])!.read(all,signal);
 expect(read.rows.length).toBe(502);expect(read.rows.at(-1)).toEqual(["sort of","form 501",1,1]);
 const base={corpusName:"Test",length:3,totalSequences:502,limit:500,offset:0,groups:["Letters"],selectedTexts:3,selectedTokens:1000,groupTokens:[1000],rows:forms.map(r=>({...r,dp:null, randomDp: null,groupCounts:[1]}))};
 const seq=await sequencesExport(question("sequences"),base,async(offset,limit)=>({...base,offset,limit,rows:base.rows.slice(offset,offset+limit)})).read(all,signal);
 expect(seq.rows.at(-1)).toEqual(["form 501",1,1,null,null,1]);
});
it("keeps concordance credits and no local path, and samples reproducibly",async()=>{
 const row={documentIndex:0,sourcePath:"/private/text.txt",displayName:"text.txt",tokenIndex:1,nodeTokenLength:2,leftContext:["a"],node:"sort of",rightContext:["thing"]};
 const item={row,corpusId:"test",corpusName:"Test",subcorpus:"Letters",title:"Text",markedTokens:[]};
 const source=ngramLinesExport(question("concordance"),[{index:0,title:"sort of",total:12,ask:async(offset,limit)=>({offset,totalLines:12,rows:Array.from({length:Math.min(12-offset,limit)},()=>item)})}],()=>({title:"A text",project:"Test",subcorpus:"Letters",credit:{title:"A text",credit:"Author.",link:"https://example.test/",licence:"CC BY 4.0"}}))!;
 const result=await source.read(all,signal);
 expect(result.rows).toHaveLength(12);expect(JSON.stringify(result)).not.toContain("/private");
 expect(result.rows[0].slice(-3)).toEqual(["CC BY 4.0","Author.","https://example.test/"]);
 const choice={...all,kind:"doc" as const,format:"docx" as const,rows:"sample"};
 expect(await source.read(choice,signal)).toEqual(await source.read(choice,signal));
});

it("keeps both selected totals together and omits repetitive phrase bases",async()=>{
 const q=question("frequency");
 q.scope={selection:{allDocuments:false,ids:[0],excludedIds:[]},subcorpus:0,ids:new Set([0]),name:"Science"};
 q.input="sort of, kind of";
 q.selectedTexts=82;q.selectedTokens=424513;
 q.summary={...summary,selectedTexts:82,selectedTokens:424513,queries:["sort of","kind of"].map(text=>({...summary.queries[0],text,stats:{...point,baseTexts:82,contributingTexts:82,baseTokens:424513}}))};
 const data=await summaryExport(q)!.read({...all,kind:"doc",format:"docx"},signal);
 expect(Object.fromEntries(data.record)).toMatchObject({"Selected texts":"82","Selected tokens":"424513"});
 expect(data.noteDetails.join(" ")).not.toContain("82 texts");
 q.selectedTexts=207;q.selectedTokens=913562;q.summary.multiCorpus=true;
 const multi=await summaryExport(q)!.read(all,signal);
 expect(Object.fromEntries(multi.record)).toMatchObject({"Selected texts":"207","Selected tokens":"913562"});
 q.selectedTokens=undefined;
 const missing=await summaryExport(q)!.read(all,signal);
 expect(Object.fromEntries(missing.record)).not.toHaveProperty("Selected texts");
 expect(Object.fromEntries(missing.record)).not.toHaveProperty("Selected tokens");
});
it("offers all rows first, omits empty Word intervals, and leaves years ungrouped",async()=>{
 const t={periodYears:10,undatedTexts:0,bins:Array.from({length:25},(_,i)=>({year:1780+i*10,tokens:2000,counts:[7],baseTokens:[2000],baseTexts:[3],contributingTexts:[3],texts:[2],intervalFactors:[null]}))};
 const source=timeExport(question("time"),t)!;
 expect(source.rows.doc[0]).toEqual({value:"all",label:"All 25",count:25});
 const doc=await source.read({...all,kind:"doc",format:"docx"},signal);
 expect(doc.rows).toHaveLength(25);
 expect(doc.rows[0][1]).toBe("1780");
 expect(doc.columns).not.toContain("Occurrences 95% interval");
 expect(doc.noteDetails).not.toContain("The 95% intervals reflect variation between texts with tokens.");
 expect((await source.read(all,signal)).columns).toContain("occurrences_low");
 for(const [per,name] of [["1000000","per_million"],["100000","per_100000"],["10000","per_10000"]] as const){
  const data=await summaryExport(question("frequency",{per}))!.read(all,signal);
  expect(data.columns).toContain(name);
 }
});
it("exports the first ten of each phrase without repeating the phrase in Word sources",async()=>{
 const make=(title:string)=>({index:0,title,total:12,ask:async(offset:number,limit:number)=>({offset,totalLines:12,rows:Array.from({length:Math.min(12-offset,limit)},()=>({row:{documentIndex:0,sourcePath:"text.txt",displayName:"text.txt",tokenIndex:1,nodeTokenLength:2,leftContext:["a"],node:title,rightContext:["thing"]},corpusId:"test",corpusName:"Test",subcorpus:"Letters",title:"Text",markedTokens:[]}))})});
 const q=question("concordance");q.input="sort of, kind of";
 const source=ngramLinesExport(q,[make("sort of"),make("kind of")])!;
 expect(source.rows.doc[0]).toEqual({value:"10",label:"First 10 of each phrase",count:20});
 const opts={...all,kind:"doc" as const,format:"docx" as const,rows:"10"};
 const result=await source.read(opts,signal);
 expect(result.rows.map(row=>row[2])).toEqual([...Array(10).fill("sort of"),...Array(10).fill("kind of")]);
 expect(result.columns).not.toContain("Phrase");
 expect(Object.fromEntries(result.record).Order).toBe("Phrase, then corpus order");
 const blank=await source.read({...opts,columns:new Set(["gap"])},signal);
 expect(blank.blankNode).toBe(true);
 expect(blank.columns.slice(4)).toEqual(["Licence","Credit","Source address"]);
 expect(blank.rows.every(row=>row.slice(4).every(cell=>cell!=="sort of"&&cell!=="kind of"))).toBe(true);
});
it("describes the two directions of neighbouring words and ascending DP",async()=>{
 const q=question("neighbours",{bars:"g2"});q.summary={...summary,queries:[summary.queries[0],{...summary.queries[0],text:"kind of"}]};
 const words=[{kind:"word" as const,word:"a",focusCount:20,otherCount:1,texts:3,focusShare:.2,otherShare:.01,g2:30,logRatio:4},{kind:"word" as const,word:"b",focusCount:10,otherCount:1,texts:3,focusShare:.1,otherShare:.01,g2:10,logRatio:3},{kind:"word" as const,word:"c",focusCount:1,otherCount:7,texts:3,focusShare:.01,otherShare:.07,g2:7,logRatio:-2},{kind:"word" as const,word:"d",focusCount:1,otherCount:21,texts:3,focusShare:.01,otherShare:.21,g2:32,logRatio:-4}];
 const data=await neighboursExport(q,{before:[],after:[],focusTotal:100,otherTotal:100,words})!.read(all,signal);
 expect(data.rows.map(r=>r.at(-1))).toEqual([30,10,7,32]);
 const source=neighboursExport(q,{before:[],after:[],focusTotal:100,otherTotal:100,words})!;
 const doc=await source.read({...all,kind:"doc",format:"docx"},signal);
 expect(doc.rows[0].slice(-3)).toEqual(["20.0%","1.00%","30.0"]);

 expect(Object.fromEntries(data.record).Order).toBe("Words with equal or greater shares for the chosen phrase by G², descending; remaining words by G², ascending");
 const seq={corpusName:"Test",length:3,totalSequences:2,limit:2,offset:0,groups:[],groupTokens:[],selectedTexts:3,selectedTokens:1000,rows:[{text:"a",count:2,texts:2,dp:.2, randomDp: 0.1,groupCounts:[]},{text:"b",count:3,texts:3,dp:.3, randomDp: 0.1,groupCounts:[]}]};
 const result=await sequencesExport(question("sequences",{sequenceSort:"dp"}),seq,async()=>seq).read(all,signal);
 expect(result.rows.map(r=>r[3])).toEqual([.2,.3]);
 expect(Object.fromEntries(result.record).Order).toBe("DP, ascending");
 expect(Object.fromEntries(result.record)).toMatchObject({"Selected texts":"3","Selected tokens":"1000"});
});

it("does not substitute corpus totals into an unknown selection in a Word note",async()=>{
 const {documentNote}=await import("../../src/features/result-export/record");
 const record:[string,string][]=[["Corpus","British English 1.1.0"],["Texts","522"],["Tokens","2164758"],["Screen","N-grams, Frequency"],["Selection","Science"],["Program","CorpusWright"]];
 expect(documentNote([...record,["Selected texts","82"],["Selected tokens","424513"]],[],new Date(2026,11,31))).toContain("Science, 82 texts, 424,513 tokens.");
 const unknown=documentNote([...record,["Selected texts","82"]],[],new Date(2026,11,31));
 expect(unknown).not.toMatch(/82 texts|2,164,758 tokens|522 texts/);
});

it("distinguishes selected and contributing texts in frequency and time exports",async()=>{
 const q=question("frequency");
 q.summary={...summary,queries:[{...summary.queries[0],stats:{...point,baseTexts:3,contributingTexts:2}}]};
 const frequency=await summaryExport(q)!.read(all,signal);
 expect(frequency.columns).toContain("texts_with_tokens");
 expect(frequency.rows[0][frequency.columns.indexOf("texts_with_tokens")]).toBe(2);
 const time={periodYears:10,undatedTexts:0,bins:[{year:1900,tokens:2000,counts:[7],baseTokens:[2000],baseTexts:[3],contributingTexts:[2],texts:[2],intervalFactors:[null]}]};
 const data=await timeExport(question("time"),time)!.read(all,signal);
 expect(data.rows[0][data.columns.indexOf("texts_with_tokens")]).toBe(2);
});
