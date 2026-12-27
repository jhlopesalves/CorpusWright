"""Audit completed sealed cells against the unchanged frozen rule."""
import hashlib
import json

from collect_test_revision import compact, compact_rows
from driver import ROOT
from run import write_atomic
from sealed_journal import records, summary_record
from verify_frozen_test import FRESH, frozen, offered, null_budget, power_path
from revise_keyness_tests import PLAN_REVISION
from wikipedia_sample import SAMPLE_CORPUS, PLAN_PATH, MANIFEST_PATH, committed


def load_cell(partition, corpus, size, unequal, ratio, draws):
    root = ROOT / "raw/C-test-revision" / partition
    area = "null" if ratio == 1 else "planted"
    stem = f"{corpus}-{int(unequal)}-{size}-{ratio:g}"
    if partition == "fresh":
        directory = root / area / stem
        if not (directory / "summary.json").is_file():
            return None
        data = json.loads((directory / "summary.json").read_text())
        batches = data.pop("batches")
        assert batches == [{"name": p.name, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
                           for p in sorted(directory.glob("batch-*.json.gz"))]
        expected = data.pop("summary")
        rows = [summary_record(r) for r in records(directory)]
        out = compact_rows(data, rows)
        assert expected == json.loads(json.dumps(out["summary"],allow_nan=False))
    else:
        path = root / area / (stem + ".json")
        if not path.is_file() or "summary" not in json.loads(path.read_text()):
            return None
        out = compact(path)
    if out["comparisons"] < draws:
        return None
    assert out["comparisons"] == draws
    assert out["size"] == size and out["unequal"] == unequal and out["ratio"] == ratio
    assert out["corpus"] == corpus and out["partition"] == partition
    return out


def main():
    choice = frozen()
    plan=committed(PLAN_PATH) if MANIFEST_PATH.exists() else None
    sample=committed(MANIFEST_PATH) if plan else None
    output = {"frozen": choice, "fresh": [], "second-look": [],
              "status": [], "complete": False}
    if sample:
        output["wikipedia_sample"]={"plan":plan,"manifest_sha256":hashlib.sha256(MANIFEST_PATH.read_bytes()).hexdigest(),
                                    "sample_sha256":sample["sample_sha256"],"strata":sample["strata"]}
        output["incomplete_full_remainder"]=[]
        root=ROOT/"raw/C-test-revision/fresh"
        for area in ("null","planted"):
            for directory in sorted((root/area).glob("portuguese-wikipedia-1-*")):
                if directory.is_dir():
                    output["incomplete_full_remainder"].append({"cell":directory.name,"draws":sum(1 for _ in records(directory)),
                                                                 "complete":(directory/"summary.json").exists()})
    for partition, corpora in [("fresh", FRESH), ("second-look", PLAN_REVISION["second_look"])]:
        for corpus in corpora:
            for cell in offered(choice,corpus):
                size, unequal = cell["size"], cell["unequal"]
                actual = SAMPLE_CORPUS if sample and corpus=="portuguese-wikipedia" and unequal else corpus
                # Until the timing record exists nothing in the fresh partition is eligible to run.
                if corpus=="portuguese-wikipedia" and unequal and not (ROOT/"part-c-wikipedia-cost.json").exists():
                    null=None
                else:
                    null = load_cell(partition, actual, size, unequal, 1.0, null_budget(choice,actual,size,unequal))
                _,extension=power_path(partition,actual,size,unequal)
                power_draws=choice["maximum_power_draws"] if extension.exists() else choice["power_draws"]
                power = load_cell(partition, actual, size, unequal, 4.0, power_draws)
                status = {"partition": partition, "corpus": corpus, **cell}
                if actual!=corpus:
                    status.update(source_corpus=actual,source_texts=sample["sample_articles"])
                for key, result in [("null", null), ("power", power)]:
                    if result:
                        output[partition].append(result)
                        status[key+"_draws"] = result["comparisons"]
                if null and power:
                    f = power["summary"]["f"]
                    status.update(
                        null_pass=null["summary"]["f"]["family_criterion"],
                        power_pass=f["power_criterion"],
                        below_power_floor=f["all"]["recovery"][0] < choice["power_floor"],
                        power_interval_contains_floor=f["all"]["recovery"][1][0] <= choice["power_floor"] <= f["all"]["recovery"][1][1],
                        correct_recovery=f.get("correct_recovery"),
                        wrong_direction=f.get("wrong_direction"),
                        equal_direction=f.get("equal_direction"),
                        one_side_pass=null["summary"]["one_side"]["family_criterion"],
                        union_pass=null["f_plus_one_side"]["criterion"],
                    )
                    status["f_pass"] = status["union_pass"]
                    status["direction_audit_pass"] = not any(f["wrong_direction"]) and not any(f["equal_direction"])
                else:
                    status["status"] = "unfinished or no eligible group"
                output["status"].append(status)
    # The primary gate is the union; power is reported separately. Count the
    # below-floor estimates across the three fresh corpora, never averaging them.
    output["size_decisions"]=[]
    for cell in offered(choice,"portuguese-wikipedia"):
        subset=[r for r in output["status"] if r["partition"]=="fresh" and r["size"]==cell["size"] and r["unequal"]==cell["unequal"]]
        complete=[r for r in subset if "f_pass" in r]
        output["size_decisions"].append({**cell,"completed":len(complete),"expected":len(subset),
            "any_null_failure":any(not r["union_pass"] for r in complete),
            "below_power_floor_cells":sum(r["below_power_floor"] for r in complete),
            "power_withdrawal":sum(r["below_power_floor"] for r in complete)>=2})
    # A completed file is not a pass for missing cells. Confirm group eligibility
    # and the entire requested design separately before any final verdict.
    write_atomic(ROOT / "raw/C-test-revision/sealed-summary.json", output)
    print("Complete cells:", sum("f_pass" in r for r in output["status"]))
    print("Failing completed cells:", [r for r in output["status"] if r.get("f_pass") is False])


if __name__ == "__main__":
    main()
