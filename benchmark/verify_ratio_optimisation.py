"""Replay fixed, previously saved draws without inspecting their outcomes to select them."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path
import tarfile
import time

from driver import Driver, selection
from run import write_atomic
from verify_frozen_test import load_fresh
from wikipedia_sample import load_sample

CORPORA = ("plos-scholarly", "brazil-federal-laws", "portuguese-wikipedia")
SIZES = (20, 40, 80, 160)
DRAWS = (0, 73, 149, 223, 299)


def saved_draws(archive):
    """Select five draw indices per recorded size, design and condition."""
    expected = {}
    for corpus in CORPORA:
        for unequal in (False, True):
            source = "portuguese-wikipedia-sample4096" if corpus == CORPORA[2] and unequal else corpus
            for size in SIZES:
                for ratio in (1, 4):
                    directory = f"C-test-revision/fresh/{'null' if ratio == 1 else 'planted'}/{source}-{int(unequal)}-{size}-{ratio}"
                    expected[directory] = (corpus, unequal, size, ratio, source)
    result = []
    with tarfile.open(archive, "r:gz") as tar:
        for file in tar:
            path = Path(file.name)
            stem = str(path.parent)
            if stem not in expected or not file.isfile() or not path.name.startswith("batch-"):
                continue
            start = int(path.name.split("-")[1].split(".")[0])
            if not any(start <= draw < start + 10 for draw in DRAWS):
                continue
            for row in json.loads(gzip.decompress(tar.extractfile(file).read())):
                if row["draw"] in DRAWS:
                    result.append((expected[stem], row, file.name))
    assert len(result) == len(CORPORA) * 2 * len(SIZES) * 2 * len(DRAWS)
    assert len({(key, row["draw"]) for key, row, _ in result}) == len(result)
    return sorted(result, key=lambda item: (item[0], item[1]["draw"]))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--english", type=Path, required=True)
    parser.add_argument("--portuguese", type=Path, required=True)
    parser.add_argument("--source", choices=[*CORPORA, "portuguese-wikipedia-sample4096"], required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    chosen = [(key, row, path) for key, row, path in saved_draws(args.archive) if key[4] == args.source]
    results = []
    with Driver(args.executable) as driver:
        if args.source.endswith("sample4096"):
            source, _ = load_sample(driver, args.portuguese)
        else:
            source, _ = load_fresh(driver, args.source, args.english if args.source == CORPORA[0] else args.portuguese)
        for (corpus, unequal, size, ratio, name), row, path in chosen:
            query = {"a": selection(row["a"]), "b": selection(row["b"]), "tokenClass": "alphabetic", "language": source["language"]}
            kw = {"query":query, "plantSeed":row["plant_seed"], "ratio":float(ratio)}
            tick = time.perf_counter()
            before = driver.command("benchmark_reference_words", **kw)
            old_time = time.perf_counter() - tick
            tick = time.perf_counter()
            after = driver.command("benchmark_keyness_f", **kw)
            new_time = time.perf_counter() - tick
            for k in ("tested", "planted", "one_side_eligible", "interval_available", "a_texts", "b_texts"):
                assert before[k] == row[k] == after[k], (corpus, unequal, size, ratio, row["draw"], k)
            assert before["methods"] == row["methods"], (corpus, unequal, size, ratio, row["draw"], "original reference changed")
            assert before["methods"][3] == after["f"], (corpus, unequal, size, ratio, row["draw"], "f changed")
            assert before["marked_words"] == after["marked_words"], (corpus, unequal, size, ratio, row["draw"], "marked words changed")
            result = {"corpus":corpus,"source":name,"unequal":unequal,"size":size,"ratio":ratio,
                      "draw":row["draw"],"plant_seed":row["plant_seed"],"path":path,"tested":before["tested"],
                      "marks":len(after["marked_words"]),"marked_words":after["marked_words"],
                      "fit_count":after["fits"],"legacy_seconds":old_time,"optimised_seconds":new_time,
                      "seconds_by_stage":after["seconds_by_stage"]}
            results.append(result)
            write_atomic(args.output, {"source":source,"binary_sha256":hashlib.sha256(args.executable.read_bytes()).hexdigest(),"rows":results})
            print(name, unequal, size, ratio, row["draw"], result["marks"], f"{old_time:.3f} -> {new_time:.3f}", flush=True)


if __name__ == "__main__":
    main()
