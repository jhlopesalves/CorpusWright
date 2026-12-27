"""Invented, source-known extraction fixtures; all are generated at runtime."""
from pathlib import Path
import html
import json
import time
from docx import Document
from reportlab.pdfgen.canvas import Canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from driver import CONFIG, ROOT
from ocr import score

FONTS=Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
PARAGRAPHS={
    "en":"A small collection contains different kinds of texts. The reader follows each sentence in order. Careful preparation preserves the meaning of the original passage.",
    "pt":"Uma coleção pequena contém diferentes tipos de textos. A leitura mantém a sequência de cada frase. A preparação cuidadosa preserva o sentido do trecho original.",
    "fr":"Une petite collection contient plusieurs types de textes. La lecture respecte l’ordre de chaque phrase. Une préparation attentive conserve le sens du passage original.",
}


def pdf_fixture(path,language,index,variant):
    pdfmetrics.registerFont(TTFont("Benchmark",str(FONTS)))
    c=Canvas(str(path),pagesize=(595,842))
    c.setFont("Benchmark",12)
    body=PARAGRAPHS[language].split(". ")
    body=[x.rstrip(".")+"." for x in body]
    ref=[]
    if variant=="columns":
        for col in range(2):
            for line,text in enumerate(body):
                # Split on spaces to fit 240 pt, without altering words.
                from reportlab.lib.utils import simpleSplit
                lines=simpleSplit(text,"Benchmark",12,240)
                for k,l in enumerate(lines):c.drawString(35+col*285,760-line*95-k*16,l)
                ref.append(text)
    elif variant=="artefacts":
        header=f"CHAPTER {index+1}"
        c.drawString(35,810,header);ref.append(header)
        for j,line in enumerate(body):
            from reportlab.lib.utils import simpleSplit
            for k,l in enumerate(simpleSplit(line,"Benchmark",12,510)):c.drawString(35,760-j*70-k*16,l)
            ref.append(line)
        c.drawString(35,120,"A footnote explains the collection.");ref.append("A footnote explains the collection.")
        c.drawString(270,45,str(index+1));ref.append(str(index+1))
    else:
        ref=body+["The ﬁle holds a line-end hyphen: pre-", "paration and extraction."]
        for j,line in enumerate(ref):
            from reportlab.lib.utils import simpleSplit
            for k,l in enumerate(simpleSplit(line,"Benchmark",12,510)):c.drawString(35,760-j*60-k*16,l)
    c.showPage();c.save()
    return "\n".join(ref)


def html_fixture(path, body, unit):
    """Original T3 fixture: visible text plus an identifying final numeral."""
    path.write_text("<html><body><p>"+html.escape(body)+"</p><p>"+str(unit+1)+"</p></body></html>",encoding="utf8")
    return f"{body}\n{unit+1}"


def run(driver):
    folder=ROOT/"material/generated/extraction";folder.mkdir(parents=True,exist_ok=True)
    rows=[]
    for language,body in PARAGRAPHS.items():
        for i in range(10):
            text=f"{body}\n{i+1}"
            for kind in ["pdf-columns","pdf-artefacts","pdf-ligature","docx","html","utf8","utf16le","utf16be","cp1252"]:
                extension=kind.split("-")[0] if kind.startswith("pdf") else kind if kind in ("docx","html") else "txt"
                path=folder/f"{language}-{i}-{kind}.{extension}"
                ref=text
                if kind.startswith("pdf"):
                    ref=pdf_fixture(path,language,i,kind.split("-")[1])
                elif kind=="docx":
                    doc=Document()
                    for sentence in text.splitlines():doc.add_paragraph(sentence)
                    doc.save(path)
                elif kind=="html":
                    ref=html_fixture(path,body,i)
                elif kind=="utf16le":
                    path.write_bytes(b"\xff\xfe"+text.encode("utf-16le"))
                elif kind=="utf16be":
                    path.write_bytes(b"\xfe\xff"+text.encode("utf-16be"))
                else:path.write_bytes(text.encode("cp1252" if kind=="cp1252" else "utf8"))
                start=time.perf_counter()
                try:
                    r=driver.call("extract",path=str(path),cleaning=CONFIG)
                    value=score(ref,{"text":r["text"],"words":[]})
                    value.update(language=language,kind=kind,unit=i,seconds=time.perf_counter()-start,
                                 warnings=r["warnings"],reference=ref,extracted=r["text"])
                except RuntimeError as e:
                    value={"language":language,"kind":kind,"unit":i,"error":str(e)}
                rows.append(value)
    return rows
