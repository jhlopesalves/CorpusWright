import { saveAnalysisResult } from "../../app/system-ipc";
import { html, button } from "../analyse/corpus/markup";
import { documentNote, provenance, slug, type ResultContext } from "./record";
import type { ExportFormat, ExportOptions, ExportSource } from "./types";

export interface ExportHost {
  source(): ExportSource | null;
  context(): ResultContext | null;
}

export function initResultExport(host: ExportHost): void {
  const opener=document.querySelector<HTMLButtonElement>("#result-export-button")!;
  const panel=document.querySelector<HTMLElement>("#result-export")!;
  const body=panel.querySelector<HTMLElement>(".result-export-body")!;
  let source:ExportSource|null=null;
  let context:ResultContext|null=null;
  let kind:ExportOptions["kind"]="doc";
  let format:"xlsx"|"csv"="xlsx";
  let row="";
  let columns=new Set<string>();
  let words=10,seed=1;
  let active:AbortController|null=null;
  let saved="";
  let previous="";
  const status=html("p",{class:"result-export-status",role:"status"});
  const close=(focus=true)=>{
    active?.abort();active=null;
    panel.hidden=true;opener.setAttribute("aria-expanded","false");
    document.body.classList.remove("with-result-export");
    if(focus&&!opener.disabled)opener.focus();
  };
  const filename=()=>slug(context!.name)+"-"+source!.name;
  const extension=():ExportFormat=>kind==="doc"?"docx":format;
  const displayedFilename=()=>filename()+"."+(extension()==="csv"&&document.documentElement.dataset.surface?"zip":extension());
  const rowChoices=()=>source!.rows[kind];
  const selected=()=>rowChoices().find(r=>r.value===row)??rowChoices()[0];
  function field(label:string, values:readonly (readonly [string,string])[], current:string, change:(value:string)=>void) {
    const select=html("select",{"aria-label":label},...values.map(([value,text])=>html("option",{value},text)));
    select.value=current;
    select.addEventListener("change",()=>change(select.value));
    return html("label",{class:"result-export-field"},html("span",{},label),select);
  }
  function draw(focus?:string) {
    if(!source||!context||panel.hidden)return;
    row=selected().value;
    const what=html("p",{class:"result-export-what"},source.title);
    const fileOptions=html("div",{class:"result-export-segment",role:"group","aria-label":"File"},...(["doc","data"] as const).map(value=>button("",value==="doc"?"Document":"Data",()=>{
      kind=value;row="";saved="";draw(value);
    },{"data-export-focus":value,"aria-pressed":String(kind===value)})));
    const help=kind==="doc"?((source.id==="lines"||source.id==="ngrams-lines")?"Word. Numbered lines and their sources.":"Word. A table with its caption and a note.")
      :source.dataHelp??((source.id==="lines"||source.id==="ngrams-lines")?"One row for each line, with its full context.":"One row for each word, without rounding.");
    const formatField=kind==="data"?field("Format",[["xlsx","Excel workbook"],["csv","CSV"]],format,value=>{format=value as typeof format;draw("Format");}):null;
    const rowsField=field((source.id==="lines"||source.id==="ngrams-lines")?"Lines":"Rows",rowChoices().map(r=>[r.value,r.label] as const),row,value=>{row=value;draw((source!.id==="lines"||source!.id==="ngrams-lines")?"Lines":"Rows");});
    const contextField=(source.id==="lines"||source.id==="ngrams-lines")&&kind==="doc"?field("Context",[5,10,15].map(n=>[String(n),n+" words on each side"] as const),String(words),value=>{words=Number(value);draw("Context");}):null;
    const seedInput=html("input",{type:"number",min:0,max:4294967295,step:1,value:seed,"aria-label":"Seed"});
    seedInput.addEventListener("input",()=>{seed=seedInput.valueAsNumber;});
    const choiceList=html("fieldset",{},html("legend",{},(source.id==="lines"||source.id==="ngrams-lines")?"Content":"Columns"));
    function checkbox(key:string,label:string,checked:boolean,disabled=false) {
      const input=html("input",{type:"checkbox",checked,disabled});
      input.addEventListener("change",()=>{if(input.checked)columns.add(key);else columns.delete(key);});
      return html("label",{class:"result-export-choice"},input,html("span",{},label));
    }
    if((source.id!=="lines"&&source.id!=="ngrams-lines"))for(const label of source.mandatory??["Occurrences"])choiceList.append(checkbox(label,label,true,true));
    for(const column of source.columns.filter(c=>!c.kind||c.kind===kind))choiceList.append(checkbox(column.key,column.label,columns.has(column.key)));
    const tooMany=kind==="data"&&format==="xlsx"&&selected().count>=1048576;
    const save=button("result-export-save","Save",()=>void write(),{disabled:!!active||tooMany||selected().count===0});
    status.textContent=tooMany?"The result exceeds Excel's row limit. CSV has no worksheet limit.":saved;
    body.replaceChildren(what,html("fieldset",{},html("legend",{},"File"),fileOptions,html("p",{class:"result-export-help"},help)),
      ...(formatField?[formatField]:[]),rowsField,...(contextField?[contextField]:[]),
      ...(row==="sample"?[html("label",{class:"result-export-field"},html("span",{},"Seed"),seedInput)]:[]),
      choiceList,save,html("p",{class:"result-export-name"},displayedFilename()),
      ...(active?[button("corpus-link","Cancel",()=>{active?.abort();active=null;saved="";draw();})]:[]),status);
    for(const el of body.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLButtonElement>("input,select,button")){
      if(active&&!el.classList.contains("corpus-link"))el.disabled=true;
    }
    if(focus){
      const el=[...body.querySelectorAll<HTMLElement>("[aria-label],[data-export-focus]")].find(el=>el.getAttribute("aria-label")===focus||el.dataset.exportFocus===focus);
      el?.focus({preventScroll:true});
    }
  }
  async function write(){
    if(!source||!context||active)return;
    const current=host.source(), ctx=host.context();
    if(!current||!ctx||current.identity!==source.identity){refresh();return;}
    if(!Number.isSafeInteger(seed)||seed<0||seed>4294967295){saved="The seed must be a whole number from 0 to 4,294,967,295.";draw("Seed");return;}
    const task=new AbortController();active=task;saved="";draw();
    const opts:ExportOptions={kind,format:extension(),rows:row,context:words,seed,columns:new Set(columns)};
    try{
      const answer=await current.read(opts,task.signal);
      task.signal.throwIfAborted();
      if(host.source()?.identity!==current.identity)throw Error("The result changed.");
      const caption=(current.id==="key"||current.id==="parts")?answer.caption:answer.caption+" in "+ctx.name;
      const {noteDetails,...result}=answer;
      const now=new Date();
      const record=provenance({...ctx,address:current.addressable?ctx.address:undefined},result.record,now);
      const file={...result,caption,name:slug(ctx.name)+"-"+current.name,record,note:documentNote(record,noteDetails,now)};
      const written=await saveAnalysisResult(file,opts.format,task.signal);
      if(!task.signal.aborted&&written)saved="Saved.";
    }catch(error){if(!task.signal.aborted)saved=String(error).replace(/^Error: /,"");}
    finally{if(active===task){active=null;draw();}}
  }
  function refresh(){
    const next=host.source(), nextContext=host.context();
    const key=next&&nextContext?JSON.stringify([nextContext.name,nextContext.overview.buildSignature,next.identity]):"";
    opener.disabled=!key;
    if(!key&&!panel.hidden){close();return;}
    if(key===previous)return;
    previous=key;active?.abort();active=null;saved="";
    const changeView=source?.id!==next?.id||source?.variant!==next?.variant;
    source=next;context=nextContext;
    if(source&&changeView){row="";columns=new Set(source.columns.filter(c=>c.checked).map(c=>c.key));}
    if(source&&!source.rows[kind].some(r=>r.value===row))row="";
    if(!panel.hidden)draw();
  }
  opener.addEventListener("click",()=>{
    refresh();
    if(opener.disabled)return;
    if(!panel.hidden){close();return;}
    const settings=document.querySelector<HTMLElement>("#settings");
    if(settings&&!settings.hidden)document.querySelector<HTMLButtonElement>("#settings-button")?.click();
    panel.hidden=false;opener.setAttribute("aria-expanded","true");document.body.classList.add("with-result-export");
    draw("doc");
  });
  panel.querySelector(".result-export-close")!.addEventListener("click",()=>close());
  document.querySelector("#settings-button")?.addEventListener("click",()=>{if(!panel.hidden)close(false);});
  document.addEventListener("keydown",event=>{
    if(event.key==="Escape"&&!panel.hidden&&!document.querySelector("dialog[open]")){
      event.preventDefault();event.stopPropagation();close();
    }
  },true);
  // The answers of a screen arrive asynchronously. Observe only the result panes,
  // not the export panel, and coalesce changes into one frame.
  let frame=0;
  const observer=new MutationObserver(()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;refresh();});});
  for(const id of ["words-view","search-view","keyness-view","prepare-workbench","corpus-view","ngrams-view"])
    {const node=document.getElementById(id);if(node)observer.observe(node,{subtree:true,childList:true,attributes:true,characterData:true});}
  document.querySelector(".frame-views")?.addEventListener("click",()=>queueMicrotask(refresh));
  refresh();
}
