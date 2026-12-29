"""Generate the real result for the pointer benchmark without committing texts."""
import json
from driver import Driver,ROOT,keyness
from material import fetch,sources

source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]=="british-english")
with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
    driver.load(source,fetch(source))
    groups={row["name"]:row["documentIds"] for row in driver.command("query_document_groups_command")}
    fixture=keyness(driver,groups["fiction"],groups["non-fiction"],source["language"])
target=ROOT/"material/plot-fixture.json"
target.parent.mkdir(parents=True,exist_ok=True)
target.write_text(json.dumps(fixture,ensure_ascii=False))
print("Real plot:",len(fixture["rows"]),"compared types")
