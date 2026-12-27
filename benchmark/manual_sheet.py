"""Draw blind annotation items: no tagger call or answer is included."""
import csv
import hashlib
import json
from pathlib import Path
import random
import re

from corpora import texts
from driver import Driver, ROOT
from material import sources, fetch

SEED=26122026
STRATA={
 "en":{"fiction":100,"meetings":100,"parliament":100,"science":100},
 "pt":{"machado":100,"news":100,"court":100,"science-news":100},
 "fr":{"fiction":200,"non-fiction":200},
}


def sentences(text):
    # Retain paragraph and sentence boundaries; exclude apparent fragments
    # rather than filling them in. No word tags are used.
    for paragraph in re.split(r"\n\s*\n",text):
        paragraph=" ".join(paragraph.split())
        for match in re.finditer(r'(?:^|(?<=[.!?])\s+)([^.!?]+(?:[.!?]+[”»\'"]?))',paragraph):
            sentence=match.group(1).strip()
            if 15<=len(sentence)<=800:
                yield sentence


def french_text(path):
    text=path.read_text(encoding="utf8")
    text=re.split(r"\*\*\* START OF THE PROJECT GUTENBERG EBOOK[^\n]*\*\*\*",text,maxsplit=1,flags=re.I)[-1]
    return re.split(r"\*\*\* END OF THE PROJECT GUTENBERG EBOOK",text,maxsplit=1,flags=re.I)[0]


def draw(driver):
    source_index={s["corpus"]:s for s in sources() if s["kind"]=="package"}
    pools={}
    for lang,names in STRATA.items():
        for stratum in names:pools[(lang,stratum)]=[]
    for corpus,language in [("british-english","en"),("carolina","pt"),("machado","pt")]:
        for path,text in texts(source_index[corpus]):
            stratum="machado" if corpus=="machado" else path.split("/")[1]
            if (language,stratum) in pools:
                for sentence in sentences(text):
                    pools[(language,stratum)].append((corpus+":"+path,sentence))
    for source in json.loads((ROOT/"french-sources.json").read_text()):
        id,stratum=source["id"],source["genre"]
        path=fetch(source)
        for sentence in sentences(french_text(path)):
            pools[("fr",stratum)].append(("Gutenberg:"+id,sentence))
    output=[]
    rng=random.Random(SEED)
    for (language,stratum),pool in sorted(pools.items()):
        quota=STRATA[language][stratum]
        rng.shuffle(pool)
        chosen=0
        for path,sentence in pool:
            word_tokens=driver.call("tokenize",text=sentence)
            if not 5<=len(word_tokens)<=50:continue
            if chosen+len(word_tokens)>quota:
                indices=sorted(rng.sample(range(len(word_tokens)),quota-chosen))
            else:
                indices=list(range(len(word_tokens)))
            sentence_id=hashlib.sha256((path+"\0"+sentence).encode()).hexdigest()[:16]
            for i in indices:
                output.append({"language":language,"stratum":stratum,"source":path,
                               "sentence_id":sentence_id,"sentence":sentence,
                               "token_position":i+1,"surface":word_tokens[i]["surface"],
                               "upos":"","lemma":""})
            chosen+=len(indices)
            if chosen==quota:break
        if chosen!=quota:raise ValueError(f"Insufficient sample {language}/{stratum}")
    return output


if __name__=="__main__":
    with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
        rows=draw(driver)
    target=ROOT/"raw/manual-annotation.csv"
    target.parent.mkdir(parents=True,exist_ok=True)
    with target.open("w",encoding="utf-8-sig",newline="") as f:
        writer=csv.DictWriter(f,fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    from collections import Counter
    print(Counter(row["language"] for row in rows))
