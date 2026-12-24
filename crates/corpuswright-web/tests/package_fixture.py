"""Create a small package of invented texts for portable annotation tests."""
import json
import sys
import zipfile

with zipfile.ZipFile(sys.argv[1], "w", compression=zipfile.ZIP_DEFLATED) as package:
    package.writestr("corpus.json", json.dumps({
        "format": 1, "id": "fixture", "status": "ready", "language": "en", "texts": 2,
    }))
    package.writestr("NOTICE.txt", "Invented texts.")
    package.writestr("texts.csv", (
        "file,subcorpus,title,author,date,source,licence,words,link,credit,processing\n"
        "texts/a/one.txt,A,One,,,,CC0,7,,Invented,\n"
        "texts/b/two.txt,B,Two,,,,CC0,5,,Invented,\n"
    ))
    package.writestr("texts/a/one.txt", "The café opened yesterday. It opens today.")
    package.writestr("texts/b/two.txt", "The café is open today.")
