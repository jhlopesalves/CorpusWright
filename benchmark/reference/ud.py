"""CoNLL-U surface alignment and token-level and part-level scoring.

The original # text field is retained. A multiword-token range is one
surface token, with its integer-id rows supplying the ordered grammatical
parts. Empty nodes are never surface tokens.
"""
from collections import Counter
from dataclasses import dataclass
import unicodedata
from pathlib import Path


@dataclass(frozen=True)
class Part:
    lemma: str
    pos: str


@dataclass(frozen=True)
class Surface:
    form: str
    parts: tuple[Part, ...]
    start: int
    end: int


@dataclass(frozen=True)
class Sentence:
    identifier: str
    document: str
    text: str
    surfaces: tuple[Surface, ...]


def read_conllu(path: Path):
    document = ""
    for index, block in enumerate(path.read_text(encoding="utf8").split("\n\n")):
        if not block.strip():
            continue
        comments=[line for line in block.splitlines() if line.startswith("#")]
        data=[line.split("\t") for line in block.splitlines() if line and not line.startswith("#")]
        if not data:
            continue
        meta={}
        for line in comments:
            if " = " in line:
                key,value=line[2:].split(" = ",1)
                meta[key]=value
        if "newdoc id" in meta:
            document=meta["newdoc id"]
        identifier=meta.get("sent_id",str(index))
        text=meta.get("text")
        if text is None:
            raise ValueError(f"No # text in {path.name}:{identifier}")
        words={int(row[0]):row for row in data if row[0].isdigit()}
        covered=set()
        surfaces=[]
        cursor=0
        for row in data:
            ident=row[0]
            if "." in ident:
                continue
            if "-" in ident:
                first,last=map(int,ident.split("-"))
                ids=list(range(first,last+1))
                covered.update(ids)
            else:
                number=int(ident)
                if number in covered:
                    continue
                ids=[number]
            form=row[1]
            while cursor<len(text) and text[cursor].isspace():
                cursor+=1
            if not text.startswith(form,cursor):
                # Never infer success from a later coincidental match.
                raise ValueError(f"Surface differs from # text in {path.name}:{identifier}")
            start=len(text[:cursor].encode("utf8"))
            cursor+=len(form)
            end=len(text[:cursor].encode("utf8"))
            parts=tuple(Part(words[i][2],words[i][3]) for i in ids)
            surfaces.append(Surface(form,parts,start,end))
        if text[cursor:].strip():
            raise ValueError(f"Unaligned suffix in {path.name}:{identifier}")
        yield Sentence(identifier,document or identifier,text,tuple(surfaces))


def normalized_lemma(value):
    # Frozen equivalence: NFC, case and straight/curly apostrophe.
    # No POS substitutions: noun/proper noun, auxiliary/verb and
    # determiner/preposition distinctions are evaluated as differences.
    return unicodedata.normalize("NFC",value).replace("’","'").casefold()


def score(sentence: Sentence, result: dict, known: set[str]):
    actual={}
    tokens=result["tokens"]
    for annotation in result["annotations"]:
        token=tokens[annotation["tokenIndex"]]
        if not token["counts"]:
            continue
        parts=[Part(annotation["lemma"],annotation["upos"].upper())]
        parts.extend(Part(p["lemma"],p["upos"].upper()) for p in annotation.get("furtherParts",[]))
        actual[(token["start"],token["end"])]=parts
    reference={(s.start,s.end):s for s in sentence.surfaces
               if any(p.pos!="PUNCT" for p in s.parts)}
    matched=actual.keys() & reference.keys()
    counts=Counter()
    counts.update({"surface_true":len(reference),"surface_predicted":len(actual),
                   "boundary_match":len(matched)})
    confusion=Counter()
    true_pos=Counter()
    pred_pos=Counter()
    mistakes=[]
    for span, surface in reference.items():
        truth=[p for p in surface.parts if p.pos!="PUNCT"]
        for p in truth: true_pos[p.pos]+=1
        predicted=actual.get(span,[])
        counts["false_splits"]+=max(0,len(predicted)-len(truth)) if span in matched else 0
        counts["missed_splits"]+=max(0,len(truth)-len(predicted)) if span in matched else 0
        pos_ok=[p.pos for p in truth]==[p.pos for p in predicted]
        lemma_ok=[p.lemma for p in truth]==[p.lemma for p in predicted]
        equivalence=[normalized_lemma(p.lemma) for p in truth]==[normalized_lemma(p.lemma) for p in predicted]
        counts["pos_correct"]+=pos_ok
        counts["lemma_correct"]+=lemma_ok
        counts["lemma_equivalent"]+=equivalence
        bucket="known" if surface.form.casefold() in known else "unseen"
        counts[bucket+"_total"]+=1
        counts[bucket+"_pos_correct"]+=pos_ok
        for i in range(max(len(truth),len(predicted))):
            label=truth[i].pos if i<len(truth) else "EXTRA"
            guess=predicted[i].pos if i<len(predicted) else "MISSING"
            confusion[(label,guess)]+=1
        if not pos_ok or not lemma_ok:
            mistakes.append({"sentence":sentence.text,"form":surface.form,"truth":[(p.lemma,p.pos) for p in truth],"prediction":[(p.lemma,p.pos) for p in predicted]})
    for parts in actual.values():
        for p in parts: pred_pos[p.pos]+=1
    for span in actual.keys()-reference.keys():
        for p in actual[span]:
            confusion[("EXTRA",p.pos)]+=1
    return counts, confusion, true_pos,pred_pos,mistakes
