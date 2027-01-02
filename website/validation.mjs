/** Render validation measurements directly from the committed benchmark records. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../benchmark/results/", import.meta.url);
const records = new Map();
const file = (name) => {
  if (!records.has(name)) records.set(name, JSON.parse(readFileSync(new URL(name, root), "utf8")));
  return records.get(name);
};
const escape = (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const ref = (area, ...path) => ["final/" + area + ".json", "result", ...path];
const lookup = ([name, ...path]) => path.reduce((value, key) => {
  assert.ok(value !== null && value !== undefined && key in Object(value), `Missing validation result ${name}: ${path.join("/")}`);
  return value[key];
}, file(name));
const int = (v) => v.toLocaleString("en-GB");
const percent = (v) => (100 * v).toFixed(1) + "%";
const formats = { integer: int, percent, percent2: (v) => (100 * v).toFixed(2) + "%", decimal: (v) => v.toFixed(3) };
function metric(path, format = "integer") {
  const value = lookup(path);
  if (value === null) return "Not available";
  assert.ok(Number.isFinite(value), `Invalid measurement: ${path.join("/")}`);
  return `<span data-result="${escape(JSON.stringify(path))}" data-format="${format}">${formats[format](value)}</span>`;
}
function rate(path) {
  return metric([...path, "estimate"], "percent")
    + (lookup([...path, "interval"]) === null ? " (no interval)" :
      ` <span class="validation-interval">[${metric([...path, "interval", 0], "percent")}, ${metric([...path, "interval", 1], "percent")}]</span>`);
}
function bounds(path, interval) {
  return metric(path, "percent") + ` <span class="validation-interval">[${metric([...interval, 0], "percent")}, ${metric([...interval, 1], "percent")}]</span>`;
}
let captionSequence = 0;
/** A stacked table shows each row as a block on a narrow screen, with the headings beside the cells. */
function stacked(html, headings) {
  return html.replace('class="validation-table-wrap"', 'class="validation-table-wrap validation-summary-wrap"')
    .replace('class="validation-table"', 'class="validation-table validation-summary"')
    .replace(/<tr><th scope="row">.*?<\/tr>/g, (row) => {
      let column = 0;
      return row.replaceAll("<td>", () => `<td data-label="${escape(headings[++column])}">`);
    });
}
function table(caption, headings, rows) {
  const head = headings.map((s) => `<th scope="col">${escape(s)}</th>`).join("");
  const id = "validation-caption-" + (++captionSequence);
  return `<div class="validation-table-wrap"><p class="validation-caption" id="${id}">${escape(caption)}</p><div class="scroll"><table class="validation-table" aria-labelledby="${id}"><thead><tr>${head}</tr></thead><tbody>${rows.map(([label, ...cells]) => `<tr><th scope="row">${escape(label)}</th>${cells.map((s) => `<td>${s}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>`;
}
const labels = { all: "All", en: "English", fr: "French", pt: "Portuguese", "british-english": "British English", carolina: "Carolina", machado: "Machado de Assis", amalgum: "AMALGUM", oanc: "OANC", "us-presidents": "US presidents", brown: "Brown" };
const result = (area) => lookup(ref(area));


const preparationRecheck = "part-c/T4-speaker-recheck.json";
function preparation() {
  const p=[preparationRecheck,"result"];
  const rows=[];
  for (const i of [2,6]) {
    const cell=[...p,"cells",i], label=i===2?"one turn per line":"blank lines between turns";
    rows.push(["Speaker labels: "+label,metric([...cell,"speaker_labels","present"]),metric([...cell,"speaker_labels","proposed"])]);
    rows.push(["Ordinary headings: "+label,metric([...cell,"ordinary_headings","present"]),metric([...cell,"ordinary_headings","proposed_as_speaker_labels"])]);
  }
  const r=[...p,"repeated_passage_proposals"];
  rows.push(["Repeated artefact lines",metric([...r,"planted_artefact_lines"]),metric([...r,"planted_artefact_lines_proposed"])]);
  rows.push(["Ordinary lines in repeated passages","Not counted",metric([...r,"ordinary_lines_proposed"])]);
  return table("Proposed exclusions in invented texts with eight turns",["Material","Present","Proposed"],rows);
}
function speakerThreshold() {
  return table("Speaker labels and headings by number of turns",["Layout","Turns per text","Labels proposed / present","Headings proposed / present"],lookup([preparationRecheck,"result","cells"]).map((r,i)=>{
    const p=[preparationRecheck,"result","cells",i];
    return [r.layout==="one_turn_per_line"?"One turn per line":"Blank lines",metric([...p,"turns_per_text"]),
      metric([...p,"speaker_labels","proposed"])+" / "+metric([...p,"speaker_labels","present"]),
      metric([...p,"ordinary_headings","proposed_as_speaker_labels"])+" / "+metric([...p,"ordinary_headings","present"])];
  }));
}
function exactMeasures() {
  const m = "M1";
  const whole = ["british-english", "carolina", "machado"];
  return table("Exact reference comparisons", ["Material", "Checks", "Disagreements"], [
    ["Small invented corpora", metric(["part-c/M1-entropy-recheck.json","result","synthetic","checks"]), metric(["part-c/M1-entropy-recheck.json","result","synthetic","failures"])],
    ...whole.map(c => [labels[c], metric(ref(m,"whole",c,"checks")), metric(ref(m,"whole",c,"failures"))])
  ]);
}
function ocr() {
  return table("Words recovered and ordered word error rate, with 95% intervals", ["Material", "Pages", "Words recovered", "Word error rate", "Empty pages"],
    [["Reserved (all)", "held_out", "all"], ...["pt","en","fr"].map(c => [labels[c], "held_out", c]), ["Development", "development", "all"]].map(([label, part, c]) => {
      const p = ref("T1",part,"groups",c);
      return [label, metric([...p,"pages"]), rate([...p,"words_right"]), rate([...p,"ordered_wer"]), metric([...p,"empty_pages","length"])];
    }));
}
function files() {
  const p=["part-c/T3-digital-summary.json"];
  return table("Digital extraction: the exception", ["Format", "Pages", "Reference words", "Words recovered"], [
    ["PDF with ligatures",metric([...p,"pages"]),metric([...p,"reference"]),metric([...p,"recovery"],"percent")],
  ]);
}
const htmlRecheck="part-c/T3-html-recheck.json";
function htmlSettings() {
  return table("HTML: visible-text reference with the two markup settings",["Setting","Files","Words recovered","Ordered word error","Character errors","Files with warnings"],["Retained","Removed"].map(setting=>{
    const p=[htmlRecheck,"result","groups","all",setting];
    return [setting,metric([...p,"pages"]),rate([...p,"recovery"]),rate([...p,"ordered_wer"]),metric([...p,"counts","char_errors"]),metric([...p,"warning_files"])];
  }));
}
function tokens() {
  const classes = ["other","hyphen-U+002D","apostrophe","abbreviation","numeric-separator","number","address"];
  const treebanks = Object.keys(result("U1").treebanks);
  return table("Exactly matched annotated token boundaries", ["Corpus", "Token class", "Reference", "Matched"], treebanks.flatMap(c =>
    classes.filter(k=>result("U1").treebanks[c][k]).map(k=>[c.replace("UD_",""), k, metric(ref("U1","treebanks",c,k,"reference")), metric(ref("U1","treebanks",c,k,"matched"))])));
}
function hyphens() {
  return table("Replacement of ordinary hyphens in the British English corpus", ["Replacement", "Characters replaced", "Tokens before", "Tokens after", "Types after"],result("U1").typographic_hyphens.map((r,i)=>[r.replacement,...["characters_changed","baseline_tokens","new_tokens","new_types"].map(k=>metric(ref("U1","typographic_hyphens",i,k)))]));
}
const annotationRecheck="part-c/U2-boundary-reconciliation.json";
// The same comparison without the reference words that have no lemma.
const lemmaRecheck="part-c/U2-lemma-recheck.json";
function annotations() {
  const reasons = {"UD_English-EWT":"Apostrophes, numbers and adjacent fragments","UD_French-Sequoia":"Apostrophe units, including l’ and d’","UD_Portuguese-Bosque":"Numbers, separators and currency signs"};
  return table("Agreement on words with matching boundaries",["Corpus","Part of speech","Boundary match","Frequent boundary differences","Lemma"],Object.entries(reasons).map(([c,reason])=>{
    const p=[annotationRecheck,"treebanks",c],r=lookup(p);
    const lemma=rate([lemmaRecheck,"treebanks",c,"lemma_same_boundary_equivalent"])+(r.lemma_manual_or_converted_from_manual?"":" (reference agreement)");
    return [c.replace("UD_",""),rate([...p,"pos_same_boundary"]),rate([...p,"boundary_match"]),escape(reason),lemma];
  }));
}
function annotationsFull() {
  return table("All nine corpora: matched boundaries and full reference",["Corpus","Boundary match","POS, same boundaries","POS, all reference words","Lemma agreement, same boundaries","Lemma agreement, all reference words"],Object.keys(lookup([annotationRecheck,"treebanks"])).map(c=>{
    const p=[annotationRecheck,"treebanks",c],q=[lemmaRecheck,"treebanks",c];
    return [c.replace("UD_",""),rate([...p,"boundary_match"]),rate([...p,"pos_same_boundary"]),rate([...p,"pos_end_to_end"]),rate([...q,"lemma_same_boundary_equivalent"]),rate([...q,"lemma_end_to_end_equivalent"])];
  }));
}
function contractions() {
  const rows=[];
  for(const [c, forms] of Object.entries(result("U3"))) {
    for (const form of ["pelo","pela","consigo","nos","des","du"]) {
      if (!forms[form]) continue;
      const p=ref("U3",c,form);
      rows.push([`${c.replace("UD_","")}: ${form}`,...["tokens","false_split","missed_split","neighbour_lemma_errors"].map(k=>metric([...p,k]))]);
    }
  }
  return table("Ambiguous contractions in the annotated test material",["Corpus and form","Cases","Wrong splits","Missed splits","Neighbour lemma errors"],rows);
}
function lemmas() {
  return table("Single-part occurrences whose assigned lemma differs from the form’s dominant lemma",["Corpus","Occurrences","Disagree","Share and 95% interval"],Object.keys(result("U4").regenerated).map(c=>{
    const p=ref("U4","regenerated",c);
    return [labels[c],metric([...p,"single_part_occurrences"]),metric([...p,"disagreement"]),bounds([...p,"fraction"],[...p,"interval"])];
  }));
}
function collocates() {
  const corpus=result("M2").corpora;
  return table("Query with the largest share above the G² reference after exchanging texts",["Corpus and query","Occurrences","Shuffle words within texts","Exchange whole texts"],Object.entries(corpus).filter(([,r])=>r.queries).map(([key,r])=>{
    const i=r.queries.reduce((best,q,j)=>q.chance.exchange_text.mean_share>r.queries[best].chance.exchange_text.mean_share?j:best,0);
    const p=ref("M2","corpora",key,"queries",i);
    return [`${labels[r.corpus]??r.corpus}: ${r.queries[i].query === "andv" ? "andv (literal token)" : r.queries[i].query}`,metric([...p,"occurrences"]),metric([...p,"chance","within_text","mean_share"],"percent"),metric([...p,"chance","exchange_text","mean_share"],"percent")];
  }));
}
function collocateStability() {
  const corpus=result("M2-attracted-exact-share").corpora;
  const order=Object.keys(result("M2").corpora); // the order of the table before this one
  assert.ok(Object.keys(corpus).every((key)=>order.includes(key)), "Every corpus needs a place in the order");
  return table("Stability and concentration of G² collocates in resampled texts",["Corpus and query","Original list","Median overlap","Tenth-percentile overlap","Mean share in the largest text"],order.filter((key)=>corpus[key]?.queries).map((key)=>{
    const r=corpus[key];
    const i=r.queries.reduce((best,q,j)=>{
      if (q.stability.g2.worst_tenth === null) return best;
      if (best === -1) return j;
      const a=q.stability.g2.worst_tenth,b=r.queries[best].stability.g2.worst_tenth;
      return a<b||(a===b&&q.occurrences>r.queries[best].occurrences)?j:best;
    },-1);
    assert.ok(i >= 0, "At least one query needs an eligible list");
    const p=ref("M2-attracted-exact-share","corpora",key,"queries",i);
    return [`${labels[r.corpus]??r.corpus}: ${r.queries[i].query === "andv" ? "andv (literal token)" : r.queries[i].query}`,metric([...p,"listed_in_original_top_twenty","g2"]),metric([...p,"stability","g2","median"],"percent"),metric([...p,"stability","g2","worst_tenth"],"percent"),metric([...p,"mean_largest_text_share","g2"],"percent")];
  }));
}
function partsMarkingRecheck() {
  const corpus=result("K9-marking-audit");
  return table("The earlier marking rule in 3,000 random comparisons per design",
    ["Corpus and texts","With a false mark","Share and 95% interval","Coverage","Criteria"],
    Object.entries(corpus).flatMap(([name,data])=>data.cells.flatMap((cell,i)=>{
      if(cell.size<20)return [];
      const p=ref("K9-marking-audit",name,"cells",i);
      assert.equal(cell.draws,3000,"The caption gives the number of comparisons");
      return [[`${labels[name]}: ${cell.size} against ${cell.unequal?"the rest":cell.size}`,
        metric([...p,"historical_false_families"]),
        metric([...p,"historical_family_error"],"percent2")+" ["+metric([...p,"historical_wilson",0],"percent2")+", "+metric([...p,"historical_wilson",1],"percent2")+"]",
        metric([...p,"coverage"],"percent2"),cell.criterion_pass?"Met":"Not met"]];
    })));
}
const extendedDesigns = Object.values(result("K9-marking-audit")).flatMap((data) => data.cells.filter((cell) => cell.size >= 20));
const unmetDesigns = extendedDesigns.filter((cell) => !cell.criterion_pass).length;
const ngramRevision = "part-c/ngram-interval-revision.json";
function ngramLimits() {
  return table("Minimum number of texts for intervals", ["Measure", "Texts"], [
    ["Rate", metric([ngramRevision,"minimum_rate_texts"])],
    ["Ratio of rates", metric([ngramRevision,"minimum_ratio_texts"])],
  ]);
}
function ngrams() {
  const revision=file(ngramRevision);
  return table("Coverage of nominal 95% intervals in generated texts",["Texts per group and relation","Concentration","Rate coverage","Ratio coverage","Intervals displayed"],revision.synthetic.map((r,i)=>{
    const p=[ngramRevision,"synthetic",i];
    const val=(kind)=>r[kind].coverage===null?"Undefined":bounds([...p,kind,"coverage"],[...p,kind,"interval"]);
    const rateShown=r.size>=revision.minimum_rate_texts,ratioShown=r.size>=revision.minimum_ratio_texts&&r.design!=="partial";
    return [`${r.size} / ${r.design}`,r.concentrated?"Concentrated":"Even",val("rate"),val("ratio"),ratioShown?"Rate and ratio":rateShown?"Rate only":"Neither"];
  }));
}
function prediction() {
  const rows=file(ngramRevision).prediction.flatMap((c,i)=>c.summary.map((r,j)=>({c,i,r,j}))).filter(({r})=>r.new.coverage!==null||r.rate_candidate?.coverage!=null);
  return table("Prediction of the other half of the real texts (not the interval displayed by the application)",["Corpus","Texts per half","Defined","Coverage and 95% interval"],rows.map(({c,i,r,j})=>{
    const p=[ngramRevision,"prediction",i,"summary",j];
    const field=r.rate_candidate?.coverage!=null?"rate_candidate":"new";
    return [labels[c.corpus],metric([...p,"size"]),metric([...p,field,"defined"]),bounds([...p,field,"coverage",0],[...p,field,"coverage",1])];
  }));
}
function ngramExample(corpus,size) {
  const r=file(ngramRevision), i=r.prediction.findIndex(x=>x.corpus===corpus);
  const j=r.prediction[i].summary.findIndex(x=>x.size===size);
  const p=[ngramRevision,"prediction",i,"summary",j,"new","coverage"];
  return bounds([...p,0],[...p,1]);
}
function ngramRatioExample() {
  const i=file(ngramRevision).synthetic.findIndex(x=>x.size===30&&x.design==="disjoint"&&x.concentrated);
  const p=[ngramRevision,"synthetic",i,"ratio"];
  return bounds([...p,"coverage"],[...p,"interval"]);
}
const sealed = "part-c/sealed-test.json";
const sealedResult = file(sealed);
const ratioStudy = "part-c/key-words-ratios-result.json";
const secondResult = file(ratioStudy);
const confirmationStudy = "part-c/key-words-limits-result.json";
const thirdResult = file(confirmationStudy);
const keyLabel = {...labels, "elife-scholarly":"eLife", "english-wikipedia":"English Wikipedia", "french-wikipedia":"French Wikipedia", "plos-scholarly":"PLOS scholarly", "brazil-federal-laws":"Brazilian federal laws", "portuguese-wikipedia":"Portuguese Wikipedia", "portuguese-wikipedia-sample4096":"Portuguese Wikipedia (sample)"};
function keyRate(path) {
  return metric([...path,0],"percent2") + ' <span class="validation-interval">[' + metric([...path,1,0],"percent2") + ', ' + metric([...path,1,1],"percent2") + ']</span>';
}
function firstDecisions() {
  const sizes=[...new Set(sealedResult.size_decisions.map(r=>r.size))];
  const outcome=(size,unequal)=>{
    const r=sealedResult.size_decisions.find(v=>v.size===size&&v.unequal===unequal);
    if(!r)return "Not measured";
    if(r.any_null_failure)return "Too many false marks";
    if(r.power_withdrawal)return "Low recovery";
    return "Pass";
  };
  return table("First study: results by group size",["Smaller group","Equal groups","Against remainder"],sizes.map(size=>[String(size),outcome(size,false),outcome(size,true)])).replace('class="validation-table"','class="validation-table validation-compact"');
}
function keyCells(partition) {
  const list=sealedResult[partition];
  return table("First study: comparisons with false marks and recovery",[ "Corpus, design and size","Random comparisons","Comparisons with false marks","Both rules [95%]","Combined reference alone [95%]","Planted comparisons","All words [95%]","20 to 49 [95%]","50 to 199 [95%]","200 or more [95%]"],list.flatMap((r,i)=>{
    if(r.ratio!==1)return [];
    const j=list.findIndex(v=>v.corpus===r.corpus&&v.size===r.size&&v.unequal===r.unequal&&v.ratio===4);
    assert.ok(j>=0);
    const p=[sealed,partition,i,"f_plus_one_side"],q=[sealed,partition,j,"summary","f"];
    const nullRate=metric([...p,"family_rate"],"percent2")+' <span class="validation-interval">['+metric([...p,"family_wilson",0],"percent2")+', '+metric([...p,"family_wilson",1],"percent2")+']</span>';
    const f=[sealed,partition,i,"summary","f"];
    const fRate=metric([...f,"family_rate"],"percent2")+' <span class="validation-interval">['+metric([...f,"family_wilson",0],"percent2")+', '+metric([...f,"family_wilson",1],"percent2")+']</span>';
    return [[keyLabel[r.corpus]+" / "+(r.unequal?"rest":"equal")+" / "+r.size,
      metric([...p,"draws"]),metric([...p,"false_families"]),nullRate,fRate,metric([...q,"draws"]),
      keyRate([...q,"correct_recovery"]),...["20-49","50-199","200+"].map(b=>keyRate([...q,"correct_by_band",b]))]];
  }));
}
function keyDecisions() {
  const sizes=[...new Set(secondResult.decisions.map(r=>r.smaller))];
  const ratios=[1,2,4,8];
  const outcome=(size,ratio)=>{
    const r=secondResult.decisions.find(v=>v.smaller===size&&v.ratio===ratio);
    if(!r||!r.measured)return "Not measured";
    if(r.null_failures.length)return "False marks";
    if(r.power_failures.length>=2)return "Low recovery";
    return "Meets both";
  };
  return table("Second study: smaller group and larger-to-smaller ratio",["Texts",...ratios.map(r=>"1:"+r)],sizes.map(size=>[String(size),...ratios.map(r=>outcome(size,r))])).replace('class="validation-table"','class="validation-table validation-compact"');
}
function permittedCells() {
  const l=thirdResult.limit;
  return thirdResult.cells.map((r,i)=>({r,i})).filter(({r})=>l&&r.smaller>=l.minimum_texts&&r.smaller*r.ratio<=l.maximum_texts&&r.ratio<=l.maximum_ratio);
}
function measuredRange(rows, path, format="percent2") {
  const values=rows.map(({i})=>[confirmationStudy,"cells",i,...path]).filter(p=>lookup(p)!==null);
  if (!values.length) return "Not measured";
  const smallest=values.reduce((a,b)=>lookup(a)<=lookup(b)?a:b);
  const largest=values.reduce((a,b)=>lookup(a)>=lookup(b)?a:b);
  return metric(smallest,format)+" to "+metric(largest,format);
}
function permittedRecovery() {
  if (!thirdResult.limit) return "";
  const pairs=[...new Set(permittedCells().map(({r})=>r.smaller+":"+r.ratio))];
  return table("Measured recovery of fourfold differences within the available designs",["Texts in each group","Comparisons with a false mark","All planted words","20 to 49","50 to 199","200 or more"],pairs.map(pair=>{
    const [size,ratio]=pair.split(":").map(Number);
    const rows=permittedCells().filter(({r})=>r.smaller===size&&r.ratio===ratio);
    return [size+" / "+size*ratio,measuredRange(rows,["null","family_rate"]),...["all","20-49","50-199","200+"].map(b=>measuredRange(rows,["power",b,"recovery",0]))];
  }));
}
function ratioCells() {
  const bands=["20-49","50-199","200+"];
  return table("Second study: comparisons with false marks and recovery",["Corpus; smaller group; ratio","Random comparisons","Comparisons with false marks","Share [95%]","Planted comparisons","All words [95%]",...bands.map(b=>b+" [95%]")],secondResult.cells.map((r,i)=>{
    const p=[ratioStudy,"cells",i,"null"],q=[ratioStudy,"cells",i,"power"];
    const recovered=(key)=>{
      const path=[...q,key,"recovery"];
      return lookup(path)===null?"Not measured":keyRate(path);
    };
    return [keyLabel[r.corpus]+" / "+r.smaller+" / 1:"+r.ratio+(r.reused?" (first study)":""),metric([...p,"draws"]),metric([...p,"false_families"]),metric([...p,"family_rate"],"percent2")+' <span class="validation-interval">['+metric([...p,"family_wilson",0],"percent2")+', '+metric([...p,"family_wilson",1],"percent2")+']</span>',metric([...q,"draws"]),recovered("all"),...bands.map(recovered)];
  }));
}
function confirmationCells() {
  const bands=["20-49","50-199","200+"];
  return table("Confirmation: comparisons with false marks and recovery",["Corpus; smaller group; ratio","Random comparisons","Comparisons with false marks","Share [95%]","Planted comparisons","All words [95%]",...bands.map(b=>b+" [95%]")],thirdResult.cells.map((r,i)=>{
    const p=[confirmationStudy,"cells",i,"null"],q=[confirmationStudy,"cells",i,"power"];
    const recovered=(key)=>{
      const path=[...q,key,"recovery"];
      return lookup(path)===null?"Not measured":keyRate(path);
    };
    return [keyLabel[r.corpus]+" / "+r.smaller+" / 1:"+r.ratio+(r.reused?" (first study)":""),metric([...p,"draws"]),metric([...p,"false_families"]),metric([...p,"family_rate"],"percent2")+' <span class="validation-interval">['+metric([...p,"family_wilson",0],"percent2")+', '+metric([...p,"family_wilson",1],"percent2")+']</span>',metric([...q,"draws"]),recovered("all"),...bands.map(recovered)];
  }));
}
function keyReal() {
  return table("Marks in the published corpus comparisons",["Corpus","Comparisons","Within the marking limits","Comparisons with marks","Marks"],thirdResult.real_summary.map((r,i)=>{
    const p=[confirmationStudy,"real_summary",i];
    return [keyLabel[r.corpus],...["comparisons","available","with_marks","marks"].map(k=>metric([...p,k]))];
  }));
}
function keyLimit() {
  return "Marks are available when each group has from 20 to 160 texts and the larger has at most four times as many as the smaller.";
}
function annotationSummary(name, measure) {
  const banks={English:"UD_English-EWT",French:"UD_French-Sequoia",Portuguese:"UD_Portuguese-Bosque"};
  return name+": "+Object.entries(banks).map(([language,c])=>language+" "+metric([annotationRecheck,"treebanks",c,measure,"estimate"],"percent")).join(", ");
}
function lemmaShare(corpus) {
  return metric(ref("U4","regenerated",corpus,"fraction"),"percent");
}
function lemmaExtreme(direction) {
  const banks=Object.entries(result("U4").regenerated);
  return lemmaShare(banks.reduce((a,b)=>direction*(b[1].fraction-a[1].fraction)>0?b:a)[0]);
}
function collocateShare(corpus, query) {
  const key=Object.keys(result("M2").corpora).find(k=>result("M2").corpora[k].corpus===corpus&&result("M2").corpora[k].queries);
  const i=result("M2").corpora[key].queries.findIndex(q=>q.query===query);
  return metric(ref("M2","corpora",key,"queries",i,"chance","exchange_text","mean_share"),"percent");
}
const partsStudy = Object.entries(result("K9").null);
const partsShare = (corpus, i) => metric(ref("K9","null",corpus,"cells",i,"family_error"),"percent");
function partsMarks() {
  const sizes=[...new Set(partsStudy.flatMap(([,r])=>r.cells.map(c=>c.size)))];
  const designs=[[false,"equal groups"],[true,"against the rest"]];
  return table("Comparisons with at least one false key part of speech under the earlier marking rule",["Texts in the smaller group",...designs.flatMap(([,name])=>partsStudy.map(([corpus])=>labels[corpus]+", "+name))],sizes.map(size=>
    [String(size),...designs.flatMap(([unequal])=>partsStudy.map(([corpus,r])=>{
      const i=r.cells.findIndex(c=>c.size===size&&c.unequal===unequal);
      return i<0?"Not measured":partsShare(corpus,i);
    }))]));
}
function partsRange(unequal, smallest, largest) {
  const cells=partsStudy.flatMap(([corpus,r])=>r.cells.map((c,i)=>({corpus,i,c}))).filter(({c})=>c.unequal===unequal&&c.size>=smallest&&c.size<=largest);
  const ordered=cells.sort((a,b)=>a.c.family_error-b.c.family_error);
  return partsShare(ordered[0].corpus,ordered[0].i)+" to "+partsShare(ordered.at(-1).corpus,ordered.at(-1).i);
}
function summary() {
  const headings=["Area","Measurement","Limit"];
  const rows=[
    ["Corpus","validation-corpus",metric(["part-c/M1-entropy-recheck.json","result","synthetic","checks"])+" exact checks; "+metric(["part-c/M1-entropy-recheck.json","result","synthetic","failures"])+" disagreements","Invented texts"],
    ["OCR","validation-files",metric(ref("T1","held_out","groups","all","words_right","estimate"),"percent")+" of the words recovered on "+metric(ref("T1","held_out","groups","all","pages"))+" reserved pages, with a word error rate of "+metric(ref("T1","held_out","groups","all","ordered_wer","estimate"),"percent")+"; "+metric(ref("T1","held_out","groups","all","empty_pages","length"))+" pages returned no text","A page can lose its text without a warning."],
    ["Parts of speech (annotation)","validation-annotation",annotationSummary("Same boundaries","pos_same_boundary")+"<br>"+annotationSummary("All reference words","pos_end_to_end"),"Test partitions of the three training treebanks; agreement does not extend automatically to other texts."],
    ["N-grams","validation-ngrams","Interval of a rate from "+metric([ngramRevision,"minimum_rate_texts"])+" texts, and of a ratio from "+metric([ngramRevision,"minimum_ratio_texts"])+" texts in each group","No interval below these sizes."],
    ["Key words","validation-key","A false mark in "+measuredRange(permittedCells(),["null","family_rate"])+" of the random comparisons<br>"+measuredRange(permittedCells(),["power","all","recovery",0])+" of the words made four times as frequent marked",keyLimit()],
    ["Key parts of speech","validation-parts","Under the earlier marking rule, a false mark in "+partsRange(false,5,40)+" of the random comparisons with equal groups of 5 to 40 texts, and in "+partsRange(true,2,2)+" with two texts against the rest","Marks are withheld pending further validation. Of the "+extendedDesigns.length+" designs with at least 20 texts in each group, "+unmetDesigns+" did not meet the criteria."]
  ];
  let html=stacked(table("Selected measurements and limits",headings,rows.map(([area,,...cells])=>[area,...cells])),headings);
  for(const [area,section] of rows)html=html.replace(`<th scope="row">${area}</th>`,`<th scope="row"><a href="#${section}">${area}</a></th>`);
  return html;
}

export function validationFacts() {
  captionSequence = 0;
  const facts={
    "validation summary":summary(),"validation key decisions":keyDecisions(),"validation key first decisions":firstDecisions(),"validation key ratios":ratioCells(),"validation key limit":keyLimit(),"validation key permitted null":measuredRange(permittedCells(),["null","family_rate"]),"validation key permitted power":measuredRange(permittedCells(),["power","all","recovery",0]),"validation key permitted rare":measuredRange(permittedCells(),["power","20-49","recovery",0]),"validation key permitted recovery":permittedRecovery(),"validation key fresh":keyCells("fresh"),"validation key second":keyCells("second-look"),"validation key confirmation":confirmationCells(),"validation key real":keyReal(),"validation key real total":metric([confirmationStudy,"totals","real_comparisons"]),"validation key real available":metric([confirmationStudy,"totals","real_available"]),"validation key real marked":metric([confirmationStudy,"totals","real_with_marks"]),"validation key real marks":metric([confirmationStudy,"totals","real_marks"]),"validation key former withheld":metric([sealed,"totals","former_withheld"]),
    "validation preparation":preparation(),"validation speaker threshold":speakerThreshold(),"validation minimum turns":metric([preparationRecheck,"result","minimum_turns"]),"validation exact":exactMeasures(),"validation ocr":ocr(),"validation extraction":files(),"validation html":htmlSettings(),"validation tokens":tokens(),"validation hyphens":hyphens(),"validation pos":annotations(),"validation pos full":annotationsFull(),"validation words without lemma":metric([lemmaRecheck,"treebanks","UD_Portuguese-PUD","reference_words_without_lemma"]),"validation contractions":contractions(),"validation lemmas":lemmas(),"validation parts marks":partsMarks(),"validation parts marking recheck":partsMarkingRecheck(),"validation parts equal":partsRange(false,5,40),"validation parts rest":partsRange(true,5,40),"validation parts two":partsRange(true,2,2),"validation parts equal twenty":partsRange(false,20,40),"validation parts rest twenty":partsRange(true,20,40),"validation parts extended":String(extendedDesigns.length),"validation parts unmet":String(unmetDesigns),"validation parts three":partsRange(true,3,3),"validation lemmas lowest":lemmaExtreme(-1),"validation lemmas highest":lemmaExtreme(1),"validation lemmas machado":lemmaShare("machado"),"validation lemmas carolina":lemmaShare("carolina"),"validation collocate machine":collocateShare("amalgum","machine"),"validation collocates":collocates(),"validation collocate stability":collocateStability(),"validation ngram limits":ngramLimits(),"validation ngrams":ngrams(),"validation prediction":prediction(),"validation min rate":metric([ngramRevision,"minimum_rate_texts"]),"validation min ratio":metric([ngramRevision,"minimum_ratio_texts"]),"validation ngram carolina ten":ngramExample("carolina",10),"validation ngram machado ten":ngramExample("machado",10),"validation ngram ratio thirty":ngramRatioExample(),
    "validation collocate checks":metric(ref("M2","exact","checks")),"validation collocate discrepancies":metric(ref("M2","exact","failures","length")),"validation ngram checks":metric(ref("M3","exact","checks")),"validation ngram discrepancies":metric(ref("M3","exact","failures","length")),
    "validation french false splits":metric(ref("U3","UD_French-Sequoia","des","false_split")),"validation french missed splits":metric(ref("U3","UD_French-Sequoia","des","missed_split"))
  };
  return facts;
}
