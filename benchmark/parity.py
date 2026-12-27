"""Native and WebAssembly parity, including repeat and order changes."""
import json
import math
import os
from pathlib import Path
import subprocess
from driver import ROOT,CONFIG,selection
from material import fetch,sources


def commands(source):
    base={"corpusVersion":1,"cleaningConfig":CONFIG}
    requests=[{"op":"reset","language":source["language"]},
      {"op":"package","path":str(fetch(source)),"sha256":source["sha256"]},
      {"op":"command","name":"build_analysis_corpus_command","args":{"request":{"indices":None,"corpusVersion":1,"buildSignature":"benchmark","cleaningConfig":CONFIG}}}]
    queries=[
      ("query_document_groups_command",{}),
      ("compute_corpus_overview_command",{}),
      ("query_frequency_list_command",{"query":{"selection":selection(),"query":"","matchMode":"contains","minimumFrequency":1,"tokenClass":"all","hideStopwords":False,"groupBy":"surface","caseFold":True,"sortKey":"frequency","sortDirection":"desc","offset":0,"limit":100}}),
      ("query_ngrams_summary_command",{"query":{"input":"sort of, kind of","selection":selection()}}),
      ("query_keyness_command",{"query":{"a":selection(list(range(5))),"b":selection(list(range(5,10))),"tokenClass":"alphabetic","language":source["language"]}}),
      ("query_concordance_collocations_command",{"query":{"query":"sort of","selection":selection(),"span":5,"direction":"both","minCooccurrence":1,"minCollocateFrequency":1,"hideStopwords":False,"sortMeasure":"g2","sortKey":"association","sortDirection":"desc","limit":20}})]
    for name,args in queries:requests.append({"op":"command","name":name,"args":base|args})
    return requests


def execute(executable,requests,threads):
    payload="".join(json.dumps(x,ensure_ascii=False)+"\n" for x in requests)
    r=subprocess.run(executable,input=payload,capture_output=True,encoding="utf8",env=os.environ|{"RAYON_NUM_THREADS":str(threads)},check=True)
    outputs=[json.loads(line) for line in r.stdout.splitlines()]
    if len(outputs)!=len(requests) or any("error" in x for x in outputs):raise RuntimeError(str([x for x in outputs if "error" in x]))
    return outputs


def compare(native,web):
    delta=[];errors=[]
    def rec(a,b,path):
        if isinstance(a,dict) and isinstance(b,dict):
            if a.keys()!=b.keys():errors.append(path+": keys differ");return
            for k in a:rec(a[k],b[k],path+"/"+str(k))
        elif isinstance(a,list) and isinstance(b,list):
            if len(a)!=len(b):errors.append(path+": lengths differ");return
            for i,(x,y) in enumerate(zip(a,b)):rec(x,y,path+"/"+str(i))
        elif isinstance(a,(float,int)) and not isinstance(a,bool) and isinstance(b,(float,int)) and not isinstance(b,bool):
            if a==b:return
            if isinstance(a,int) and isinstance(b,int):errors.append(path+": integer difference");return
            delta.append((abs(a-b),abs(a-b)/max(abs(a),abs(b),1e-300),path))
            if not math.isclose(a,b,rel_tol=1e-9,abs_tol=1e-12):errors.append(path+": numerical difference")
        elif a!=b:errors.append(path+": value differs")
    rec(native,web,"")
    return {"errors":errors,"float_differences":len(delta),"maximum_absolute":max((x[0] for x in delta),default=0),"maximum_relative":max((x[1] for x in delta),default=0)}


def order_test(source,native,wasm):
    from corpora import texts
    selected=list(texts(source))[:12]
    base={"corpusVersion":1,"cleaningConfig":CONFIG}
    def request(items):
        return [{"op":"reset","language":source["language"]}]+[
            {"op":"text","path":name,"text":text} for name,text in items]+[
            {"op":"command","name":"build_analysis_corpus_command","args":{"request":{"indices":None,"corpusVersion":1,"buildSignature":"order","cleaningConfig":CONFIG}}},
            {"op":"command","name":"query_frequency_list_command","args":base|{"query":{"selection":selection(),"query":"","matchMode":"contains","minimumFrequency":1,"tokenClass":"all","hideStopwords":False,"groupBy":"surface","caseFold":True,"sortKey":"frequency","sortDirection":"desc","offset":0,"limit":100}}}]
    def comparable(outputs):
        overview=outputs[-2]["value"]
        rows=outputs[-1]["value"]["items"]
        # Document ids are assigned at load; compare only text-independent measures.
        return {"overview":{k:overview[k] for k in ("totalTokens","totalTypes","lexicalSpectrum","frequencyConcentration")},
                "words":sorted([{k:r[k] for k in ("token","frequency","documentFrequency","dispersion","ratePerMillion")} for r in rows],key=lambda r:r["token"])}
    normal=request(selected);reverse=request(reversed(selected))
    baseline=comparable(execute(native,normal,1))
    return {"texts":len(selected),"native_order":compare(baseline,comparable(execute(native,reverse,1))),
            "wasm_order":compare(baseline,comparable(execute(wasm,reverse,1)))}

def run():
    source=next(s for s in sources() if s["corpus"]=="british-english" and s["kind"]=="package")
    req=commands(source)
    native=[str(ROOT.parent/"target/release/corpuswright-benchmark")]
    wasm=["node",str(ROOT/"wasm-driver.cjs")]
    baseline=execute(native,req,1)
    return {"requests":len(req),"native_repeat":compare(baseline,execute(native,req,1)),
            "thread_count":compare(baseline,execute(native,req,4)),
            "wasm":compare(baseline,execute(wasm,req,1)),
            "reordered":order_test(source,native,wasm),
            "scope":"Public command parity using Node WebAssembly, not a real browser window. Project save/reopen not tested here."}
