"""Compare competing readings on the pinned training and development sentences.

The test split is deliberately not opened here. Only aligned ambiguous
surfaces and their immediate neighbours contribute diagnostic records.
"""
import argparse
import json
from pathlib import Path

from driver import Driver, ROOT
from reference.ud import read_conllu

FORMS = {"pt": {"pelo", "pela", "pelos", "pelas", "consigo", "nos"},
         "fr": {"du", "des"}}


def parts(annotation):
    return [annotation["upos"], *(x["upos"] for x in annotation["furtherParts"])]


def info(annotation):
    if annotation is None:
        return {"lemma": "", "pos": "BOUNDARY", "parts": []}
    return {"lemma": annotation["lemma"].lower(), "pos": annotation["upos"],
            "parts": parts(annotation)}


def run(driver, file, language, partition):
    for sentence in read_conllu(file):
        ambiguous=[item for item in sentence.surfaces if item.form.casefold() in FORMS[language]]
        if not ambiguous:
            continue
        answer=driver.call("tag_readings", language=language,text=sentence.text)
        indexed={(token["start"],token["end"]):index for index,token in enumerate(answer["tokens"])}
        for item in ambiguous:
            index=indexed.get((item.start,item.end))
            if index is None:
                continue
            readings={}
            for name in ("whole","split","current"):
                annotations=answer[name]
                readings[name]={
                    "prev":info(annotations[index-1] if index else None),
                    "node":info(annotations[index]),
                    "next":info(annotations[index+1] if index+1<len(annotations) else None),
                }
            yield {"language":language,"partition":partition,"form":item.form.casefold(),
                   "id":sentence.identifier,"gold_split":len(item.parts)>1,
                   "gold_parts":[p.pos for p in item.parts], "readings":readings}


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--driver",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args()
    sources=json.loads((ROOT/"treebank-sources.json").read_text())
    with Driver(args.driver) as driver,args.output.open("w",encoding="utf8") as out:
        for bank in sources:
            language=bank["language"]
            if language not in FORMS:
                continue
            for file in bank["files"]:
                name=file["file"]
                partition=next((p for p in ("train","dev") if f"-{p}.conllu" in name),None)
                if partition is None:
                    continue
                for row in run(driver,ROOT/"material/treebanks"/name,language,partition):
                    out.write(json.dumps(row,ensure_ascii=False)+"\n")
                out.flush()
                print(name,flush=True)


if __name__=="__main__":
    main()
