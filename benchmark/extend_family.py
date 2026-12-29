"""Extend first-stage null cells whose family-error decision is unresolved."""
import json

from driver import Driver, ROOT
from material import fetch, sources
from run import PLAN, RAW, k1_cell, write_atomic


def main():
    with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
        for source in sources():
            if source["kind"]!="package" or source["corpus"] not in PLAN["development"]:
                continue
            path=RAW/f"K1-aggregate-{source['corpus']}.json"
            data=json.loads(path.read_text())
            # An interval straddling 2% cannot establish failure of the underlying
            # rate, and an upper endpoint >=3% cannot establish acceptance.
            # Retain all previous draws, including those where the raw rate is high.
            pending=[row for row in data["cells"] if row["draws"] and
                     row["family_wilson"][0]<=PLAN["false_family_limit"] and
                     not row["criterion_met"]]
            if not pending:continue
            driver.load(source,fetch(source))
            groups=driver.command("query_document_groups_command")
            for old in pending:
                size=old["size"];unequal=old["unequal"];seed=old["seed"]
                raw=RAW/"K1"/f"{source['corpus']}-{int(unequal)}-{size}.json"
                draws=max(1000,len(json.loads(raw.read_text())))
                measured=k1_cell(driver,groups,source["language"],size,unequal,draws,seed,raw)
                old.update(measured)
                write_atomic(path,data)
                print(source["corpus"],size,unequal,measured["draws"],measured["family_rate"],measured["family_wilson"],flush=True)


if __name__=="__main__":
    main()
