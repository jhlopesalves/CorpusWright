"""Measure the production recognition route, using immutable image and reference hashes."""
from collections import Counter, defaultdict
import hashlib
import io
import json
from pathlib import Path
import re
import statistics
import time
import zipfile

import fitz
import numpy as np
from PIL import Image
from rapidfuzz.distance import Levenshtein

from driver import ROOT
from reference.inference import cluster_ratio_interval

MATERIAL=ROOT/"material"
RAW=ROOT/"raw/T1"
WORD=re.compile(r"[^\W_]+(?:[-'’][^\W_]+)*")
ACCENT=re.compile(r"[^\x00-\x7f]")


def normal(text):
    return " ".join(text.translate(str.maketrans({"’":"'","‘":"'","“":'"',"”":'"',"—":"-","–":"-","\f":" "})).split())


def words(text):
    return WORD.findall(normal(text).lower())


def image_pdf(raw: bytes, target: Path, dpi: int=300):
    """Lossless image embedding at the explicit prior 300 dpi convention."""
    with Image.open(io.BytesIO(raw)) as source:
        image=source.copy() if source.mode in ("L","RGB") else source.convert("RGB")
    pixels=image.tobytes()
    png=io.BytesIO()
    image.save(png,format="PNG")
    with fitz.open() as pdf:
        page=pdf.new_page(width=image.width*72/dpi,height=image.height*72/dpi)
        xref=page.insert_image(page.rect,stream=png.getvalue())
        pix=fitz.Pixmap(pdf,xref)
        if (pix.width,pix.height,pix.samples)!=(image.width,image.height,pixels):
            raise ValueError("Image did not survive lossless embedding.")
        pdf.save(target,deflate=True)


def prepare_development(archive: Path):
    records=json.loads((ROOT/"scan-sources.json").read_text())
    if hashlib.sha256(archive.read_bytes()).hexdigest()!=records["archive_sha256"]:
        raise ValueError("Scan archive checksum differs")
    target=MATERIAL/"scans/development"
    target.mkdir(parents=True,exist_ok=True)
    with zipfile.ZipFile(archive) as z:
        for record in records["pages"]:
            raw=z.read(record["image"])
            reference=z.read(record["text"])
            if hashlib.sha256(raw).hexdigest()!=record["image_sha256"] or hashlib.sha256(reference).hexdigest()!=record["text_sha256"]:
                raise ValueError(f"Source hash differs: {record['name']}")
            pdf=target/(record["name"]+".pdf")
            if not pdf.exists():
                image_pdf(raw,pdf)
            (target/record["text"]).write_bytes(reference)
            yield record|{"pdf":str(pdf),"reference":str(target/record["text"])}


def edit_counts(a,b):
    ops=Levenshtein.editops(a,b)
    confusion=Counter()
    stats=Counter(op.tag for op in ops)
    for op in ops:
        source=a[op.src_pos] if op.tag!="insert" else ""
        target=b[op.dest_pos] if op.tag!="delete" else ""
        confusion[(source,target)]+=1
    return stats,confusion


def score(reference, recognition):
    true=normal(reference)
    read=normal(recognition["text"])
    a,b=words(true),words(read)
    counts,errors=edit_counts(a,b)
    char_counts,char_errors=edit_counts(true,read)
    accented=Counter(w for w in a if ACCENT.search(w))
    observed=Counter(b)
    # Align the words emitted by Tesseract's TSV to reference tokens using
    # the same lexical rule, keeping the confidence of each generated token.
    confidence=[]
    generated=[]
    for item in recognition["words"]:
        pieces=words(item["text"])
        generated.extend(pieces)
        confidence.extend([item["confidence_millionths"]/1_000_000]*len(pieces))
    bad=set(op.dest_pos for op in Levenshtein.editops(a,generated) if op.tag in {"replace","insert"})
    bands=Counter()
    wrong=Counter()
    for i,c in enumerate(confidence):
        band=min(9,max(0,int(c//10)))
        bands[band]+=1
        wrong[band]+=i in bad
    return {"reference_words":len(a),"observed_words":len(b),
            "words_right":sum((Counter(a)&observed).values()),
            "accented_words":sum(accented.values()),
            "accented_right":sum((accented&observed).values()),
            "reference_chars":len(true),"char_errors":sum(char_counts.values()),
            "substitutions":counts["replace"],"omissions":counts["delete"],"insertions":counts["insert"],
            "letter_confusions":[[a,b,n] for (a,b),n in char_errors.items()],
            "word_confusions":[[a,b,n] for (a,b),n in errors.items()],
            "confidence_bands":[[n,bands[n],wrong[n]] for n in range(10)],
            "errors_below_60":sum(wrong[n] for n in range(6)),
            "errors_with_confidence":sum(wrong.values()),"tsv_text_tokens":len(generated),
            "unscored_omissions":sum(op.tag=="delete" for op in Levenshtein.editops(a,generated))}


def summarize(rows, seed):
    groups=defaultdict(Counter)
    fields=["reference_words","observed_words","words_right","accented_words","accented_right","reference_chars","char_errors","substitutions","omissions","insertions","errors_below_60","errors_with_confidence","unscored_omissions"]
    chars=Counter()
    lex=Counter()
    bands=Counter()
    wrong=Counter()
    for row in rows:
        groups[row["work"]].update({f:row[f] for f in fields})
        chars.update({(a,b):n for a,b,n in row["letter_confusions"]})
        lex.update({(a,b):n for a,b,n in row["word_confusions"]})
        bands.update({k:n for k,n,_ in row["confidence_bands"]})
        wrong.update({k:n for k,_,n in row["confidence_bands"]})
    out={"pages":len(rows),"volumes":len(groups),"counts":dict(sum(groups.values(),Counter())),
         "empty_pages":[r["name"] for r in rows if not r["observed_words"]],
         "seconds":sum(row["seconds"] for row in rows),"median_seconds":statistics.median(row["seconds"] for row in rows),
         "letter_confusions":[[a,b,n] for (a,b),n in chars.most_common(30)],
         "word_confusions":[[a,b,n] for (a,b),n in lex.most_common(30)],
         "confidence_bands":[{"band":k,"words":bands[k],"wrong":wrong[k],"proportion_wrong":wrong[k]/bands[k] if bands[k] else None} for k in range(10)]}
    if len(groups)<10:
        out["source_units"]=[{"name":name,"counts":dict(counts)} for name,counts in groups.items()]
    for band in out["confidence_bands"]:
        index=band["band"]
        grouped=defaultdict(lambda:[0,0])
        for row in rows:
            _,words_in_band,wrong_in_band=row["confidence_bands"][index]
            grouped[row["work"]][0]+=wrong_in_band
            grouped[row["work"]][1]+=words_in_band
        active=[pair for pair in grouped.values() if pair[1]]
        band["source_units"]=len(active)
        band["interval"]=cluster_ratio_interval([a for a,b in active],[b for a,b in active],seed)[1] if active else None
    for metric,denominator in [("words_right","reference_words"),("accented_right","accented_words"),("char_errors","reference_chars"),("errors_below_60","errors_with_confidence")]:
        if not sum(v[denominator] for v in groups.values()):
            continue
        estimate,interval=cluster_ratio_interval([v[metric] for v in groups.values()],[v[denominator] for v in groups.values()],seed)
        page=[r[metric]/r[denominator] for r in rows if r[denominator]]
        loss=metric=="char_errors"
        out[metric]={"estimate":estimate,"interval":interval,"median":statistics.median(page),
                     "worst_tenth":float(np.quantile(page,.9 if loss else .1)),
                     "worst":max(page) if loss else min(page)}
    errors=[r["substitutions"]+r["omissions"]+r["insertions"] for r in rows]
    for r,e in zip(rows,errors):
        groups[r["work"]]["word_errors"]+=e
    estimate,interval=cluster_ratio_interval([v["word_errors"] for v in groups.values()],[v["reference_words"] for v in groups.values()],seed)
    rates=[e/r["reference_words"] for r,e in zip(rows,errors)]
    out["ordered_wer"]={"estimate":estimate,"interval":interval,"median":statistics.median(rates),"worst_tenth":float(np.quantile(rates,.9)),"worst":max(rates)}
    return out


def run_development(driver, archive, seed, *, resume=False):
    base=MATERIAL/"release/extracted/usr"
    binary=base/"bin/ocr-tesseract"
    models=base/"lib/CorpusWright/ocr/tessdata"
    RAW.mkdir(parents=True,exist_ok=True)
    rows=[]
    process_errors=[]
    for record in prepare_development(archive):
        checkpoint=RAW/(record["name"]+".json")
        if resume and checkpoint.exists():
            rows.append(json.loads(checkpoint.read_text())["scores"])
            continue
        start=time.perf_counter()
        try:
            response=driver.call("ocr",path=record["pdf"],language={"pt":"pt","en":"en","fr":"fr"}[record["language"]],binary=str(binary),models=str(models))
            seconds=time.perf_counter()-start
            scores=score(Path(record["reference"]).read_text(encoding="utf8"),response["recognition"])
            scores.update({k:record[k] for k in ["name","work","year","columns","language"]},seconds=seconds,model=response["recognition"]["identity"])
            checkpoint.write_text(json.dumps({"scores":scores,"recognition":response},ensure_ascii=False)+"\n")
            rows.append(scores)
            print(record["name"],scores["words_right"],scores["reference_words"],round(seconds,3),flush=True)
        except RuntimeError as error:
            process_errors.append({"name":record["name"],"error":str(error)})
            print(record["name"],str(error),flush=True)
    summary={"process_errors":process_errors,"groups":{}}
    for name,subset in [("all",rows)]+[(lang,[r for r in rows if r["language"]==lang]) for lang in ("en","fr","pt")]:
        if subset: summary["groups"][name]=summarize(subset,seed)
    (RAW/"development-summary.json").write_text(json.dumps(summary,indent=2,ensure_ascii=False)+"\n")
    return summary


def run_held(driver,seed,resume=False):
    from select_scans import FRAME
    base=MATERIAL/"release/extracted/usr"
    binary=base/"bin/ocr-tesseract";models=base/"lib/CorpusWright/ocr/tessdata"
    pages=json.loads((FRAME/"acquisition.json").read_text())
    raw=ROOT/"raw/T1-heldout";raw.mkdir(parents=True,exist_ok=True)
    rows=[];errors=[]
    for record in pages:
        if "acquisition_error" in record:
            errors.append(record);continue
        path=raw/(record["name"]+".json")
        if resume and path.exists():
            rows.append(json.loads(path.read_text())["scores"]);continue
        image=(FRAME/record["image_path"]).read_bytes()
        ref=(FRAME/record["text_path"]).read_bytes()
        if hashlib.sha256(image).hexdigest()!=record["image_sha256"] or hashlib.sha256(ref).hexdigest()!=record["text_sha256"]:
            raise ValueError("Held-out resource changed.")
        pdf=FRAME/(record["name"]+".pdf")
        if not pdf.exists():image_pdf(image,pdf)
        start=time.perf_counter()
        try:
            response=driver.call("ocr",path=str(pdf),language=record["language"],binary=str(binary),models=str(models))
            scores=score(ref.decode(),response["recognition"])
            scores.update(name=record["name"],work=record["file"],year=record["year"],
                          columns=record["columns"],language=record["language"],seconds=time.perf_counter()-start)
            path.write_text(json.dumps({"scores":scores,"recognition":response},ensure_ascii=False)+"\n")
            rows.append(scores)
            print(record["name"],scores["words_right"],scores["reference_words"],flush=True)
        except RuntimeError as error:
            errors.append({"name":record["name"],"error":str(error)})
    summary={"errors":errors,"groups":{}}
    for name,subset in [("all",rows)]+[(lang,[r for r in rows if r["language"]==lang]) for lang in ("en","fr","pt")]+[(period,[r for r in rows if (r["year"]<1900)==(period=="before1900")]) for period in ("before1900","1900andlater")]:
        if subset and all(r["reference_words"] for r in subset):summary["groups"][name]=summarize(subset,seed)
    (raw/"summary.json").write_text(json.dumps(summary,indent=2,ensure_ascii=False)+"\n")
    return summary
