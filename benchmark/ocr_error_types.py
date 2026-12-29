"""Conservative diagnostic counts of line breaks and historical glyph changes.

An apparent modernisation is not automatically an OCR mistake of that type.
Candidate spellings are reported separately from the edit-alignment scores.
"""
from collections import Counter,defaultdict
import json
import re

from driver import ROOT
from ocr import words

BREAK = re.compile(r"([^\W_]+)[-‐‑]\s*\n\s*([^\W_]+)",re.UNICODE)


def errors():
    results={}
    for name,folder,ref_dir in (("development","T1","development"),("held_out","T1-heldout","held-out")):
        groups=defaultdict(Counter)
        examples=defaultdict(Counter)
        for path in (ROOT/"raw"/folder).glob("*.json"):
            raw=json.loads(path.read_text())
            if "scores" not in raw:continue
            row=raw["scores"]
            lang=row["language"]
            group=groups[lang]
            if name=="development":
                record=next(x for x in json.loads((ROOT/"scan-sources.json").read_text())["pages"] if x["name"]==row["name"])
                ref=ROOT/"material/scans"/ref_dir/record["text"]
            else:
                ref=ROOT/"material/scans"/ref_dir/(row["name"]+".txt")
            true=ref.read_text(encoding="utf8")
            text=raw["recognition"]["recognition"]["text"]
            vocabulary=Counter(words(true))
            group["pages"]+=1
            group["reference_words"]+=row["reference_words"]
            group["reference_line_end_hyphens"]+=len(BREAK.findall(true))
            for first,second in BREAK.findall(text):
                group["recognised_line_end_hyphens"]+=1
                if vocabulary[(first+second).casefold()]:
                    group["recognised_split_matches_joined_reference"]+=1
            for actual,recovered,count in row["word_confusions"]:
                if not actual or not recovered:continue
                if "ſ" in actual and recovered==actual.replace("ſ","s"):
                    group["long_s_to_s"]+=count
                if "ſ" in actual and recovered==actual.replace("ſ","f"):
                    group["long_s_to_f"]+=count
                if lang=="pt" and (
                    ("ph" in actual and recovered==actual.replace("ph","f")) or
                    ("th" in actual and recovered==actual.replace("th","t")) or
                    ("y" in actual and recovered==actual.replace("y","i"))):
                    group["candidate_modern_spelling"]+=count
                    examples[lang][(actual,recovered)]+=count
                if lang=="en" and "æ" in actual and recovered in (actual.replace("æ","ae"),actual.replace("æ","e")):
                    group["candidate_modern_spelling"]+=count
                    examples[lang][(actual,recovered)]+=count
        results[name]={lang:dict(group)|{"candidate_examples":[[a,b,n] for (a,b),n in examples[lang].most_common(30)]} for lang,group in groups.items()}
    return {"interpretation":"Exact pattern counts, not an exhaustive classification of spelling modernisation. Line-end hyphens can be lexical; matching joined words is only a candidate.","groups":results}


if __name__=="__main__":
    from run import write_atomic
    result=errors()
    write_atomic(ROOT/"raw/T1-error-types.json",result)
    print(json.dumps(result,ensure_ascii=False))
