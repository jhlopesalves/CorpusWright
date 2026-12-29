"""Select a held-out frame from validated Wikisource page metadata before OCR.

The alphabetical windows are a reproducible sampling frame, not an assertion
that all Wikisource pages were sampled uniformly. Inaccessible or unlicensed
files are excluded on metadata before calling any OCR.
"""
from collections import defaultdict
import hashlib
import json
import random
import re
import time
import unicodedata
from urllib.parse import urlencode,unquote
from urllib.request import Request,urlopen
from pathlib import Path

ROOT=Path(__file__).resolve().parent
FRAME=ROOT/"material/scans/held-out"
CATEGORIES={"en":"Category:Validated","fr":"Catégorie:Page validée","pt":"Categoria:!Páginas validadas"}
SEED=26122026
YEAR=re.compile(r"(?<!\d)(1[6-8]\d\d|19[0-2]\d)(?!\d)")
VOLUME=re.compile(r"(.+\.(?:djvu|pdf))/(\d+)$",re.I)


def api(site,**parameters):
    url=f"https://{site}/w/api.php?"+urlencode({"format":"json","action":"query",**parameters})
    with urlopen(Request(url,headers={"User-Agent":"CorpusWright validation research; https://jhlopesalves.com"}),timeout=45) as raw:
        return json.load(raw)


def canonical(s):
    return unicodedata.normalize("NFC",s).replace("_"," ").casefold()


def frame():
    previous=json.loads((ROOT/"scan-sources.json").read_text())["pages"]
    used=set()
    for row in previous:
        title=unquote(row["page_address"].split("/wiki/")[-1]).replace("_"," ")
        volume=VOLUME.search(title.split(":",1)[-1])
        if volume: used.add(canonical(volume[1]))
    rng=random.Random(SEED)
    candidates=[]
    # Each alphabetical window is fixed before any transcription is fetched.
    # Date strata use filenames with exactly one unambiguous printed year.
    prefixes=list("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
    for language,category in CATEGORIES.items():
        seen=set()
        for prefix in prefixes:
            data=api(language+".wikisource.org",list="categorymembers",cmtitle=category,
                     cmtype="page",cmlimit=350,cmstartsortkeyprefix=prefix)
            for item in data.get("query",{}).get("categorymembers",[]):
                if item["pageid"] in seen:continue
                seen.add(item["pageid"])
                title=item["title"]
                match=VOLUME.fullmatch(title.split(":",1)[-1])
                if not match:continue
                filename,page=match.groups()
                years=set(YEAR.findall(filename))
                if len(years)!=1 or canonical(filename) in used:continue
                year=int(next(iter(years)))
                candidates.append({"language":language,"title":title,"pageid":item["pageid"],
                                   "file":filename,"page":int(page),"year":year,
                                   "period":"before1900" if year<1900 else "1900andlater"})
            time.sleep(.08)
        print(language,len(seen),len([c for c in candidates if c["language"]==language]),flush=True)
    FRAME.mkdir(parents=True,exist_ok=True)
    (FRAME/"candidate-frame.json").write_text(json.dumps(candidates,indent=2,ensure_ascii=False)+"\n")
    return candidates


def select_metadata(candidates):
    groups=defaultdict(lambda:defaultdict(list))
    for r in candidates:
        groups[(r["language"],r["period"])][canonical(r["file"])].append(r)
    rng=random.Random(SEED)
    orders={}
    for stratum,volumes in sorted(groups.items()):
        names=sorted(volumes)
        rng.shuffle(names)
        orders[stratum]=[rng.choice(volumes[name]) for name in names]
    selected=[]
    # 17 volumes per stratum: 102 distinct volumes, one page each.
    # If an inaccessible or unlicensed file occurs, use the next fixed random
    # candidate. No image or OCR output is consulted for this selection.
    for stratum,order in orders.items():
        target=17
        accepted=0
        for start in range(0,len(order),30):
            batch=order[start:start+30]
            titles="|".join("File:"+r["file"] for r in batch)
            data=api("commons.wikimedia.org",prop="imageinfo",iiprop="extmetadata|url|sha1",titles=titles)
            metadata={canonical(p["title"].split(":",1)[1]):p for p in data.get("query",{}).get("pages",{}).values()}
            for r in batch:
                page=metadata.get(canonical(r["file"]),{})
                if not page.get("imageinfo"): continue
                info=page["imageinfo"][0]
                license_data=info.get("extmetadata",{})
                licence=license_data.get("LicenseShortName",{}).get("value","")
                if not ("public domain" in licence.lower() or licence.lower() in ("cc0","pdm","pd")):
                    continue
                selected.append(r|{"licence":licence,"file_sha1":info.get("sha1"),"file_url":info["url"]})
                accepted+=1
                if accepted>=target:break
            if accepted>=target:break
        print("Selected",stratum,accepted,flush=True)
    (FRAME/"selection.json").write_text(json.dumps(selected,ensure_ascii=False,indent=2)+"\n")
    return selected


if __name__=="__main__":
    FRAME.mkdir(parents=True,exist_ok=True)
    target=FRAME/"candidate-frame.json"
    source=json.loads(target.read_text()) if target.exists() else frame()
    select_metadata(source)
