"""Read only public, checksum-verified packages; no corpus data is committed."""
from collections import Counter, defaultdict
import csv
import io
import zipfile

from material import fetch


def texts(source):
    path=fetch(source)
    with zipfile.ZipFile(path) as z:
        labels=defaultdict(dict)
        if "labels.csv" in z.namelist():
            for row in csv.DictReader(io.StringIO(z.read("labels.csv").decode("utf8"))):
                line=int(row["line"])
                labels[row["file"]].setdefault(line,[]).append(row["label"])
        for name in sorted(n for n in z.namelist() if n.startswith("texts/") and n.endswith(".txt")):
            text=z.read(name).decode("utf8")
            # Explicit labelled positions, not a heuristic for speaker names.
            if labels[name]:
                lines=text.splitlines(keepends=True)
                for number,parts in labels[name].items():
                    line=lines[number-1]
                    for label in parts:
                        if not line.startswith(label):
                            raise ValueError(f"Speaker label differs: {name}:{number}")
                        line=" "*len(label)+line[len(label):]
                    lines[number-1]=line
                text="".join(lines)
            yield name,text


def tokenised(driver,source):
    for name,text in texts(source):
        yield name,[row["key"] for row in driver.call("tokenize",text=text)]


def word_matrix(token_stream):
    docs=[Counter(tokens) for _,tokens in token_stream]
    return docs,Counter({w:sum(d[w] for d in docs) for w in set().union(*(d.keys() for d in docs))})
