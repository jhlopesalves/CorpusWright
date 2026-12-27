"""Freeze selected validated pages and their rendered transcriptions.

Never substitute another page for an unreadable page or a bad recognition.
Public metadata and hashes can be committed; image and text are cached only.
"""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from html.parser import HTMLParser
import json
from pathlib import Path
import time
from urllib.parse import urlencode
from urllib.request import Request,urlopen

from select_scans import FRAME, api


class Transcript(HTMLParser):
    VOID={"br","img","link","meta","hr","input","wbr"}
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack=[]
        self.chunks=[]
        self.columns=False

    def handle_starttag(self,tag,attrs):
        attributes=dict(attrs)
        classes=attributes.get("class","").split()
        active="pagetext" in classes or any(x[1] for x in self.stack)
        hidden=tag in ("script","style") or any(x[2] for x in self.stack)
        if active and any("multicol" in c.lower() or "column" in c.lower() for c in classes):
            self.columns=True
        if active and not hidden and tag in ("p","br","div","tr","li","td","hr"):
            self.chunks.append("\n")
        if tag not in self.VOID:self.stack.append((tag,active,hidden))

    def handle_startendtag(self,tag,attrs):
        self.handle_starttag(tag,attrs)
        if tag not in self.VOID:self.handle_endtag(tag)

    def handle_endtag(self,tag):
        for index in range(len(self.stack)-1,-1,-1):
            if self.stack[index][0]==tag:
                active=self.stack[index][1] and not self.stack[index][2]
                self.stack=self.stack[:index]
                if active and tag in ("p","div","tr","li","td"):self.chunks.append("\n")
                break

    def handle_data(self,data):
        if self.stack and self.stack[-1][1] and not self.stack[-1][2]:
            self.chunks.append(data)

    def text(self):
        return "\n".join(line.strip() for line in "".join(self.chunks).splitlines() if line.strip())


def download(url):
    with urlopen(Request(url,headers={"User-Agent":"CorpusWright public validation research; https://jhlopesalves.com"}),timeout=60) as response:
        return response.read()


def acquire(index,row):
    name=f"held-{row['language']}-{index:03}"
    manifest=FRAME/(name+".json")
    if manifest.exists():return json.loads(manifest.read_text())
    try:
        url=f"https://{row['language']}.wikisource.org/w/api.php?"+urlencode({"format":"json","action":"parse","pageid":row["pageid"],"prop":"text|revid|wikitext"})
        response=json.loads(download(url))["parse"]
        html=response["text"]["*"]
        if "quality4" not in html and 'level="4"' not in response["wikitext"]["*"]:
            raise ValueError("Validated quality no longer confirmed")
        parser=Transcript();parser.feed(html)
        text=parser.text()
        data=api("commons.wikimedia.org",prop="imageinfo",titles="File:"+row["file"],iiprop="url|size",iiurlwidth=1280,iiurlparam=f"page{row['page']}-1280px")
        info=next(iter(data["query"]["pages"].values()))["imageinfo"][0]
        image=download(info["thumburl"])
        dest=FRAME/(name+".jpg")
        dest.write_bytes(image)
        ref=FRAME/(name+".txt")
        ref.write_text(text,encoding="utf8")
        result=row|{"name":name,"page_revision":response["revid"],"image_url":info["thumburl"],
                    "image_sha256":sha256(image).hexdigest(),"text_sha256":sha256(text.encode()).hexdigest(),
                    "text_path":ref.name,"image_path":dest.name,"columns":"template indicates columns" if parser.columns else "not established",
                    "transcription_url":url}
    except Exception as e:
        result=row|{"name":name,"acquisition_error":f"{type(e).__name__}: {e}"}
    manifest.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n")
    print(name,"error" if "acquisition_error" in result else "acquired",flush=True)
    return result


if __name__=="__main__":
    selected=json.loads((FRAME/"selection.json").read_text())
    with ThreadPoolExecutor(max_workers=3) as pool:
        results=list(pool.map(lambda pair:acquire(*pair),enumerate(selected,1)))
    (FRAME/"acquisition.json").write_text(json.dumps(results,ensure_ascii=False,indent=2)+"\n")
    print("Acquired",sum("acquisition_error" not in r for r in results),"of",len(results))


def prepare_pinned():
    """Reacquire the frozen selection and fail if any reference has changed."""
    FRAME.mkdir(parents=True, exist_ok=True)
    rows=json.loads((FRAME.parents[2]/"heldout-scan-sources.json").read_text())["pages"]
    def restore(row):
        if "acquisition_error" in row:
            return row
        image=FRAME/row["image_path"]
        ref=FRAME/row["text_path"]
        if not image.exists() or sha256(image.read_bytes()).hexdigest()!=row["image_sha256"]:
            data=download(row["image_url"])
            if sha256(data).hexdigest()!=row["image_sha256"]:
                raise ValueError("Image hash differs: "+row["name"])
            image.write_bytes(data)
        if not ref.exists() or sha256(ref.read_bytes()).hexdigest()!=row["text_sha256"]:
            url=f"https://{row['language']}.wikisource.org/w/api.php?"+urlencode(
                {"format":"json","action":"parse","oldid":row["page_revision"],"prop":"text|revid"})
            response=json.loads(download(url))["parse"]
            parser=Transcript()
            parser.feed(response["text"]["*"])
            data=parser.text().encode()
            if sha256(data).hexdigest()!=row["text_sha256"]:
                raise ValueError("Transcription hash differs: "+row["name"])
            ref.write_bytes(data)
        return row
    with ThreadPoolExecutor(max_workers=3) as pool:
        rows=list(pool.map(restore,rows))
    (FRAME/"acquisition.json").write_text(json.dumps(rows,ensure_ascii=False,indent=2)+"\n")
