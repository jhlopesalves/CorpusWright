"""Prepare the two committed confirmation sources, retaining verified whole texts."""
import argparse
from collections import Counter
import csv
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile
import unicodedata

from lxml import etree
import pyarrow.parquet as pq

from driver import ROOT
from run import write_atomic

WORD = re.compile(r"[^\W_]+(?:['’-][^\W_]+)*")
FOOTER = re.compile(r"^(?:references(?: and notes)?|notes(?: and references)?|bibliography|see also|external links|further reading|sources(?: and references)?|gallery|works|publications|discography|filmography|selected bibliography)$", re.I)
TITLE = re.compile(r"^(?:list of|timeline of|chronology of|appendix:|category:|template:|portal:|wikipedia:)|\(disambiguation\)$|\b(?:album|song|music|lyrics|poem|poetry|film|television series|episode|massacre|attack|assassination|weapon|missile|terrorism|shooting|suicide)\b", re.I)
RISK = re.compile(r'["“”«»„]|\b(?:song lyrics|songs?|poems?|poetry|verse|sung|quotation|quoting|copyright|massacres?|attacks?|terrorism|terrorists?|shootings?|weapons?|missiles?|explosives?|bombing|bombs?|rifles?|machine guns?|artillery|drones?|grenades?|assassinations?|homicides?|suicide|self-harm|rape|sexual violence|wars?|battles?|combat|armed conflicts?|armed forces|summary executions?)\b', re.I)
PERSON = re.compile(r"\b(?:living people|born (?:in|on)|births in)\b", re.I)
CREATIVE = re.compile(r"(?im)^\s*(?:plot|synopsis|summary|characters|list of episodes)\s*$|\b(?:is|was) (?:a|an|the) [^.!?\n]{0,70}\b(?:novel|fictional character|film|television series|video game)\b")
FAULT = re.compile(r"[\uFEFF\uFFFD\u0000-\u0008\u000B-\u001F\u007F-\u009F\uE000-\uF8FF]|â€|Ã[£§©¡]|Â[°±]|Î¼|¡[X¦§¨@]|\(\s*\)|\b(?:of|in|for|with|by|between|to|the|a|an)\s+[.,;:]|\{\{|\[\[|<ref", re.I)
CONTACT = re.compile(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b")
SCI_RISK = re.compile(r'\b(?:song lyrics|poem|poetry|massacre|terrorism|terrorist|shooting|firearm|weapon|missile|explosive|bombing|bombs?|rifles?|machine gun|artillery|attack drone|grenade|assassination|homicide|suicide|self-harm|rape|sexual violence|armed conflict|summary execution|patient case report|case history|reproduced with permission|all rights reserved|copyrighted material|third.party copyright)\b|[©®]', re.I)


def committed(path):
    raw = subprocess.check_output(["git","-C",str(ROOT.parent),"show",f"HEAD:benchmark/{path.name}"])
    assert raw == path.read_bytes()
    return json.loads(raw)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()


def count(text):
    return len(WORD.findall(text))


def clean_wiki(title, raw):
    if TITLE.search(title) or len(raw)<850 or len(raw)>65000:
        return None,"title or length"
    lines=[unicodedata.normalize("NFC",v).rstrip() for v in raw.splitlines()]
    end=next((i for i,v in enumerate(lines) if FOOTER.fullmatch(v.strip())),None)
    if end is None: return None,"no footer"
    text="\n".join(lines[:end]).strip()+"\n"
    if not re.search(r"[.!?][\s)]*\Z",text): return None,"uncertain end"
    if any(p.search(text) for p in (RISK,PERSON,CREATIVE,FAULT,CONTACT)): return None,"screened text"
    n=count(text)
    if not 250<=n<=6500: return None,"word length"
    lengths=[count(p.strip()) for p in text.split("\n\n") if p.strip()]
    if sum(v for v in lengths if v>=30)<0.87*n or sum(v>=30 for v in lengths)<3: return None,"not sustained prose"
    return text,"accepted"


def manifest(root, meta, records, stats):
    records.sort(key=lambda r:r["path"])
    h=hashlib.sha256()
    for r in records:
        h.update(r["path"].encode()+b"\0"+bytes.fromhex(r["sha256"]))
    groups=Counter(r["group"] for r in records)
    result={"corpus":meta["corpus"],"revision":meta["revision"],"licence":meta["licence"],"texts":len(records),"words":sum(r["words"] for r in records),"groups":dict(groups),"sha256":h.hexdigest(),"stats":stats,"articles":records}
    if "version" in meta: result["version"]=meta["version"]
    write_atomic(root/"manifest.json",result)
    print(meta["corpus"],"texts",len(records),"words",result["words"],"groups",dict(groups),"sha256",h.hexdigest(),flush=True)


def wiki(root):
    meta=committed(ROOT/"key-words-limits-wikipedia-source.json")
    root.mkdir(parents=True,exist_ok=True)
    for name in ("shards","articles","completed"): (root/name).mkdir(exist_ok=True)
    records=[];seen=set();ids=set();stats=Counter()
    for shard in meta["shards"]:
        file=root/"shards"/Path(shard["path"]).name
        checkpoint=root/"completed"/(file.stem+".json")
        if checkpoint.exists():
            saved=json.loads(checkpoint.read_text());assert saved["source"]==shard
            for r in saved["articles"]:
                assert r["id"] not in ids and r["sha256"] not in seen and digest(root/r["path"])==r["sha256"]
                records.append(r);ids.add(r["id"]);seen.add(r["sha256"])
            stats.update(saved["stats"])
            print(file.name,"verified checkpoint",len(saved["articles"]),flush=True)
            continue
        if not file.exists():
            url=f"https://huggingface.co/datasets/wikimedia/wikipedia/resolve/{meta['revision']}/{shard['path']}"
            subprocess.run(["curl","-fLsS","--retry","3","--max-time","1800",url,"-o",str(file.with_suffix(".part"))],check=True)
            file.with_suffix(".part").rename(file)
        assert file.stat().st_size==shard["bytes"] and digest(file)==shard["sha256"],file
        start=len(records);local=Counter()
        for batch in pq.ParquetFile(file).iter_batches(batch_size=2048,columns=["id","url","title","text"]):
            for row in batch.to_pylist():
                local["source rows"]+=1
                if not row["id"].isdigit() or not row["url"].startswith("https://en.wikipedia.org/wiki/"):
                    local["wrong source"]+=1;continue
                body,reason=clean_wiki(row["title"],row["text"])
                local[reason]+=1
                if body is None:continue
                data=body.encode();sha=hashlib.sha256(data).hexdigest()
                if sha in seen or row["id"] in ids:local["duplicate"]+=1;continue
                seen.add(sha);ids.add(row["id"])
                name=f"articles/page-{row['id']}.txt";(root/name).write_bytes(data)
                records.append({"path":name,"group":"articles","sha256":sha,"words":count(body),"id":row["id"],"url":row["url"],"title":row["title"],"source_shard":shard["path"],"source_text_sha256":hashlib.sha256(row["text"].encode()).hexdigest()})
                local["written"]+=1
        write_atomic(checkpoint,{"source":shard,"stats":dict(local),"articles":records[start:]})
        stats.update(local);file.unlink()
        print(file.name,dict(local),flush=True)
    assert len(records)>=640
    manifest(root,meta,records,dict(stats))


def plain(node):
    return re.sub(r"\s+"," ",unicodedata.normalize("NFC","".join(node.itertext()))).strip()


def clean_science(raw):
    parser=etree.XMLParser(resolve_entities=False,no_network=True,recover=False,huge_tree=False)
    try: article=etree.fromstring(raw,parser)
    except etree.XMLSyntaxError:return None,"invalid XML"
    if article.tag!="article" or article.get("article-type")!="research-article" or article.get("{http://www.w3.org/XML/1998/namespace}lang","en")!="en":return None,"non-research or non-English"
    licences=article.xpath("./front/article-meta/permissions/license")
    if not any("creativecommons.org/licenses/by/4.0" in etree.tostring(x,encoding="unicode").lower() for x in licences):return None,"not explicit CC BY 4"
    if article.xpath("./front/article-meta/related-article[contains(@related-article-type,'retract')]") or article.xpath(".//related-article[contains(@related-article-type,'retract')]"):return None,"retraction relation"
    subject=article.xpath("./front/article-meta/article-categories/subj-group[@subj-group-type='major-subject-area']/subject")
    if not subject:subject=article.xpath("./front/article-meta/article-categories/subj-group[@subj-group-type='heading']/subject")
    subject=[plain(s) for s in subject if plain(s).lower() not in {"research article","research advance","short report","article"}]
    if not subject:return None,"missing subject"
    group=re.sub(r"[^a-z0-9]+","-",subject[0].lower()).strip("-")
    if not group:return None,"missing subject"
    doi=article.xpath("./front/article-meta/article-id[@pub-id-type='doi']/text()")
    title=article.xpath("./front/article-meta/title-group/article-title")
    if not doi or not title:return None,"missing attribution"
    # Whole prose article, title, abstract and main-body paragraphs only; omit citations, figure/table captions, supplements and references.
    nodes=title+article.xpath("./front/article-meta/abstract[not(@abstract-type='toc')]/p|./body//p[not(ancestor::fig or ancestor::table-wrap or ancestor::supplementary-material or ancestor::boxed-text or ancestor::ref-list or ancestor::ack or ancestor::fn-group)]")
    paragraphs=[]
    for node in nodes:
        # Only bibliographic references are deleted. Retain the readable
        # text of links, formulae and other cross-references.
        for x in list(node.xpath(".//xref[@ref-type='bibr']")):
            parent=x.getparent()
            if parent is not None:
                tail=x.tail or ""
                prev=x.getprevious()
                if prev is not None:prev.tail=(prev.tail or "")+tail
                else:parent.text=(parent.text or "")+tail
                parent.remove(x)
        p=plain(node)
        # Removing a bibliographic reference must not leave empty citation
        # punctuation or a space before punctuation that trips the screen.
        p=re.sub(r"\(\s*[,;–—-]*\s*\)","",p)
        p=re.sub(r"\[\s*[,;–—-]*\s*\]","",p)
        p=re.sub(r"\s+([.,;:!?])",r"\1",p)
        p=re.sub(r" {2,}"," ",p).strip()
        if p:paragraphs.append(p)
    text="\n\n".join(paragraphs)+"\n"
    if SCI_RISK.search(text) or CONTACT.search(text) or FAULT.search(text):return None,"sensitive or third-party"
    n=count(text)
    if n<250 or len(paragraphs)<3:return None,"insufficient valid prose"
    return (group,subject[0],doi[0],paragraphs[0],text,n),"accepted"


def elife(root,archive):
    meta=committed(ROOT/"key-words-limits-elife-source.json")
    root.mkdir(parents=True,exist_ok=True)
    retraction_meta=committed(ROOT/"key-words-limits-elife-retractions.json")
    retraction_file=root.parent.parent/"metadata"/"retraction_watch.csv"
    assert digest(retraction_file)==retraction_meta["sha256"]
    with retraction_file.open(encoding="utf-8-sig",newline="") as f:
        retracted={r["OriginalPaperDOI"].strip().lower() for r in csv.DictReader(f) if r["OriginalPaperDOI"].strip()}
    wanted={r["path"]:r for r in meta["files"]}
    seen=set();records=[];stats=Counter();total=0;groups=Counter()
    # The archived order is verified against the frozen catalogue; extract XML only from the published article directory.
    with tarfile.open(archive,"r:gz") as tf:
        entries={}
        for member in tf:
            name=member.name.split("/",1)[-1]
            if name in wanted and member.isfile():entries[name]=member
        assert set(entries)==set(wanted),(len(entries),len(wanted))
        for path in sorted(wanted):
            ref=wanted[path];member=entries[path]
            with tf.extractfile(member) as f:raw=f.read()
            assert len(raw)==ref["bytes"] and hashlib.sha1(f"blob {len(raw)}\0".encode()+raw).hexdigest()==ref["git_blob_sha1"],path
            stats["members examined"]+=1
            result,reason=clean_science(raw);stats[reason]+=1
            if result is None:continue
            group,subject,doi,title,text,n=result
            if doi.strip().lower() in retracted:stats["retraction index"]+=1;continue
            data=text.encode();sha=hashlib.sha256(data).hexdigest()
            if sha in seen:stats["duplicate"]+=1;continue
            seen.add(sha)
            name=f"{group}/elife-{ref['id']}.txt";out=root/name;out.parent.mkdir(exist_ok=True);out.write_bytes(data)
            records.append({"path":name,"group":group,"subject":subject,"id":ref["id"],"doi":doi,"title":title,"words":n,"sha256":sha,"source_path":path,"source_git_blob_sha1":ref["git_blob_sha1"]})
            groups[group]+=1;total+=n
            if len(records)%250==0:print("selected",len(records),"words",total,"groups",dict(groups),flush=True)
            if total>=meta["target_words"] and max(groups.values(),default=0)>=640:break
    manifest(root,meta,records,dict(stats))
    assert max(groups.values(),default=0)>=640,"No subject with 640 accepted scientific articles"


def main():
    p=argparse.ArgumentParser();p.add_argument("--corpus",choices=["english-wikipedia","elife-scholarly"],required=True);p.add_argument("--directory",type=Path,required=True);p.add_argument("--archive",type=Path);a=p.parse_args()
    assert subprocess.check_output(["git","-C",str(ROOT.parent),"show","HEAD:benchmark/key-words-limits-plan.toml"])==(ROOT/"key-words-limits-plan.toml").read_bytes()
    if a.corpus=="english-wikipedia":wiki(a.directory)
    else:elife(a.directory,a.archive)


if __name__=="__main__":main()
