"""Known locations of planted repeat artefacts and speaker labels."""
from collections import Counter
from pathlib import Path
import json

from driver import CONFIG,ROOT
from ocr import words


def run(driver):
    folder=ROOT/"material/generated/repeated"
    folder.mkdir(parents=True,exist_ok=True)
    truth={}
    lengths={}
    for i in range(30):
        lines=[
            "Annual archive report",
            f"Page {i+1}",
            f"A reader examined sample {i+100} for the collection.",
            "The methods are described in the next section.",
            "The findings vary according to the original source.",
            f"An authentic paragraph with unique code {i+200}.",
            "Reproduction is permitted with acknowledgement.",
            "Published by the survey department",
            f"Ref {i+1:03}",
        ]
        path=folder/f"t{i:02}.txt"
        path.write_text("\n".join(lines)+"\n")
        for row,line in enumerate(lines,1):
            key=(path.name,row)
            lengths[key]=len(words(line))
            truth[key]=row in {1,2,7,8,9}
    candidates=driver.call("artifacts",path=str(folder),cleaning=CONFIG)
    found=set()
    for candidate in candidates:
        for example in candidate["examples"]:
            number=example.get("line_number",example.get("lineNumber"))
            if not number:continue
            file=Path(example.get("file_path",example.get("filePath"))).name
            matched=example.get("matched_text",example.get("matchedText"))
            for offset,line in enumerate(matched.splitlines()):
                key=(file,number+offset)
                if key in truth:found.add(key)
    tp=sum(truth[k] for k in found)
    fp=len(found)-tp
    total=sum(truth.values())
    predicted_tokens=sum(lengths[k] for k in found)
    actual_tokens=sum(lengths[k] for k,v in truth.items() if v)
    correct_tokens=sum(lengths[k] for k in found if truth[k])
    # Speaker labels: genuine repeated labels and recurring ordinary
    # introductory headings should not be conflated.
    driver.call("reset",language="en")
    for i in range(15):
        text="\n".join(["A: We prepared several texts.","B: The collection is ready.","A: Let us begin.","B: Fine."])
        driver.call("text",path=f"speech/{i:02}.txt",text=text)
    for i in range(15):
        text="\n".join(["Background: The study has several stages.","Background: The references are complete.","Results: We note a difference.","Results: Further comparison is necessary."])
        driver.call("text",path=f"prose/{i:02}.txt",text=text)
    labels=driver.call("command",name="find_speaker_labels",args={})
    driver.call("reset",language="en")
    for i in range(15):
        text="\n\n".join(["ALICE: We prepared several texts.","BOB: The collection is ready.","ALICE: Let us begin.","BOB: Fine."]*3)
        driver.call("text",path=f"speech/{i:02}.txt",text=text)
    for i in range(15):
        text="\n\n".join(["Background: The study has several stages.","Results: We note a difference.","Background: The references are complete.","Results: Further comparison is necessary."]*3)
        driver.call("text",path=f"prose/{i:02}.txt",text=text)
    longer=driver.call("command",name="find_speaker_labels",args={})
    long_tp=sum(item["count"] for r in longer if r["path"].startswith("speech") for item in r["labels"])
    long_fp=sum(item["count"] for r in longer if r["path"].startswith("prose") for item in r["labels"])
    speech=sum(item["count"] for r in labels if r["path"].startswith("speech") for item in r["labels"])
    erroneous=sum(item["count"] for r in labels if r["path"].startswith("prose") for item in r["labels"])
    return {"artefacts":{"true":total,"found_correct":tp,"false_positive":fp,"missed":total-tp,
                        "true_tokens":actual_tokens,"predicted_tokens":predicted_tokens,"correct_tokens":correct_tokens,
                        "candidates":len(candidates)},
            "speaker_labels":{"true":60,"found":speech,"missed":60-speech,"false_positive":erroneous,"ordinary_openings":60},
            "speaker_paragraph_labels":{"true":180,"found":long_tp,"missed":180-long_tp,"false_positive":long_fp,"ordinary_openings":180},
            "raw":{"candidates":candidates,"labels":labels,"paragraph_labels":longer}}
