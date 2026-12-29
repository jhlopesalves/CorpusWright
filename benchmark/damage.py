"""Single-factor damage on synthetic pages with known text."""
import csv
import io
import json
from pathlib import Path
import random
import time

import numpy as np
from PIL import Image,ImageDraw,ImageFont,ImageFilter

from driver import ROOT
from ocr import image_pdf,score

FONT=Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
STEPS={
    "resolution":[300,225,150,100,75],
    "noise":[0,5,10,20,40],
    "blur":[0,.5,1,2,3],
    "rotation":[0,1,2,3,5],
    "illumination":[0,20,40,60,80],
    "jpeg":[100,80,60,40,20],
    "type":[14,12,10,8,6],
    "grey":[255,230,210,190,170],
}


def pages(seed):
    sheet=ROOT/"raw/manual-annotation.csv"
    if not sheet.exists():
        raise FileNotFoundError("Generate the blind sheet before drawing synthetic pages.")
    pools={}
    for row in csv.DictReader(sheet.open(encoding="utf-8-sig")):
        pools.setdefault(row["language"],{})[row["sentence_id"]]=row["sentence"]
    rng=random.Random(seed)
    for lang,sentences in sorted(pools.items()):
        unique=list(sentences.values());rng.shuffle(unique)
        groups=[unique[3*i:3*i+3] for i in range(10)]
        if not groups[-1]:
            groups[-1]=[groups[0].pop()]
        if any(not group for group in groups):
            raise ValueError(f"Not enough distinct sentences for ten nonempty {lang} inputs")
        for i,group in enumerate(groups):
            yield lang,i," ".join(group)


def render(text,kind,level,seed):
    font_points=level if kind=="type" else 12
    dpi=300
    font=ImageFont.truetype(str(FONT),round(font_points*dpi/72))
    image=Image.new("L",(1600,1900),255)
    draw=ImageDraw.Draw(image)
    if kind=="grey":
        draw.rectangle((160,150,1440,1750),fill=int(level))
    line=""
    lines=[]
    for word in text.split():
        proposed=(line+" "+word).strip()
        if draw.textlength(proposed,font=font)>1150:
            lines.append(line);line=word
        else:line=proposed
    if line:lines.append(line)
    y=250
    for line in lines:
        draw.text((220,y),line,font=font,fill=0)
        y+=round(font_points*dpi/72*1.5)
    if y>1650:raise ValueError("Synthesised source overflows the page")
    if kind=="resolution":
        dpi=level
        image=image.resize((round(image.width*dpi/300),round(image.height*dpi/300)),Image.Resampling.LANCZOS)
    elif kind=="noise":
        rng=np.random.default_rng(seed)
        image=Image.fromarray(np.clip(np.asarray(image,dtype=float)+rng.normal(0,level,size=(image.height,image.width)),0,255).astype("uint8"))
    elif kind=="blur":
        image=image.filter(ImageFilter.GaussianBlur(level))
    elif kind=="rotation":
        image=image.rotate(level,resample=Image.Resampling.BICUBIC,fillcolor=255)
    elif kind=="illumination":
        gradient=np.linspace(-level,0,image.width)
        image=Image.fromarray(np.clip(np.asarray(image,dtype=float)+gradient[None,:],0,255).astype("uint8"))
    elif kind=="jpeg":
        compressed=io.BytesIO();image.save(compressed,format="JPEG",quality=int(level));compressed.seek(0);image=Image.open(compressed).copy()
    return image,dpi


def run(driver,seed,*,pilot,resume):
    folder=ROOT/"material/generated/damage";folder.mkdir(parents=True,exist_ok=True)
    raw=ROOT/"raw/T2";raw.mkdir(parents=True,exist_ok=True)
    base=ROOT/"material/release/extracted/usr"
    rows=[]
    for language,index,text in pages(seed):
        if pilot and index>0:continue
        for kind,levels in STEPS.items():
            for level in levels:
                label=f"{language}-{index}-{kind}-{level}"
                result=raw/(label+".json")
                if resume and result.exists():
                    rows.append(json.loads(result.read_text()))
                    continue
                try:
                    image,dpi=render(text,kind,level,seed+index)
                    memory=io.BytesIO();image.save(memory,format="PNG")
                    path=folder/(label+".pdf")
                    image_pdf(memory.getvalue(),path,dpi)
                    start=time.perf_counter()
                    response=driver.call("ocr",path=str(path),language=language,binary=str(base/"bin/ocr-tesseract"),models=str(base/"lib/CorpusWright/ocr/tessdata"))
                    values=score(text,response["recognition"])
                    row={"language":language,"unit":index,"kind":kind,"level":level,
                         "seconds":time.perf_counter()-start,**values}
                except (RuntimeError,ValueError) as error:
                    row={"language":language,"unit":index,"kind":kind,"level":level,"error":str(error)}
                result.write_text(json.dumps(row,ensure_ascii=False)+"\n")
                rows.append(row)
                print(label,row.get("words_right"),row.get("reference_words"),row.get("error"),flush=True)
    return rows
