"""Measure dominant-lemma disagreement against the stored per-text annotations.

These are automatic annotations, not independently human-labelled truth. The
stored count layer can identify errors for single-part forms, but cannot recover
the order or union of simultaneous grammatical readings for contractions.
"""
from collections import Counter,defaultdict
import gzip
import json
import unicodedata
from material import fetch, digest


def fold(word):
    return unicodedata.normalize("NFC",word).replace("’","'").lower()


def run(source,local_path=None):
    path=fetch(source) if local_path is None else local_path
    if digest(path)!=source["sha256"]:raise ValueError("Annotation checksum differs")
    with gzip.open(path,"rt",encoding="utf8") as f:
        layer=json.load(f)["layer"]
    forms=layer["surface_terms"];lemmas=layer["lemma_table"]["entries"]
    counts=defaultdict(Counter)
    multipart=set()
    for doc in layer["documents"]:
        for row in doc["term_counts"]:
            form=fold(forms[row["surface_term_id"]])
            if row.get("part",0)!=0:
                multipart.add(form);continue
            if row["lemma_id"]>=0:counts[form][fold(lemmas[row["lemma_id"]])]+=row["count"]
    error=0;total=0;omitted=0
    queries=defaultdict(lambda:Counter())
    dominant={}
    rows=[]
    for form,values in counts.items():
        mass=sum(values.values())
        if form in multipart:
            omitted+=mass;continue
        best=min(values,key=lambda lemma:(-values[lemma],lemma!=form,lemma))
        dominant[form]=best
        correct=values[best]
        total+=mass;error+=mass-correct
        if correct!=mass:rows.append({"form":form,"total":mass,"dominant":best,"other":mass-correct,"other_fraction":(mass-correct)/mass})
        for lemma,c in values.items():
            queries[lemma]["truth"]+=c
        queries[best]["predicted"]+=mass
        queries[best]["correct"]+=correct
    worst=sorted(rows,key=lambda row:(-row["other"],row["form"]))[:50]
    query_results=[]
    for lemma,c in queries.items():
        if c["truth"]>=20 and (c["truth"]!=c["correct"] or c["predicted"]!=c["correct"]):
            query_results.append({"lemma":lemma,**c,"precision":c["correct"]/c["predicted"] if c["predicted"] else None,"recall":c["correct"]/c["truth"]})
    # Resample whole texts, not the many tokens within them.
    from reference.inference import cluster_ratio_interval
    units=[]
    for doc in layer["documents"]:
        wrong=total_doc=0
        for row in doc["term_counts"]:
            form=fold(forms[row["surface_term_id"]])
            if row.get("part",0)!=0 or form not in dominant or row["lemma_id"]<0:continue
            total_doc+=row["count"]
            wrong+=row["count"]*(fold(lemmas[row["lemma_id"]])!=dominant[form])
        if total_doc:units.append((wrong,total_doc))
    estimate,interval=cluster_ratio_interval([a for a,b in units],[b for a,b in units],26122026)
    return {"corpus":source["corpus"],"annotation_sha256":source["sha256"],"single_part_occurrences":total,
            "disagreement":error,"fraction":estimate,"interval":interval,"units":len(units),"multipart_occurrences_omitted":omitted,
            "worst_forms":worst,"query_results":sorted(query_results,key=lambda x:x["truth"]-x.get("correct",0),reverse=True)[:50],
            "limitation":"Agreement with automatic stored labels, not human accuracy. Multi-part forms excluded because aggregate counts cannot recover per-occurrence unions."}
