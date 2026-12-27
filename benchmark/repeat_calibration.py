"""Reproduce the previous calibration's draw stream, independently of new seeds."""
from pathlib import Path
import json

from driver import Driver,ROOT,keyness
from material import fetch,sources
from reference.inference import wilson,cluster_ratio_interval
from run import write_atomic


class PreviousStream:
    """Published experiment's unsigned 64-bit xorshift selection, not a statistic."""
    def __init__(self):
        self.state=88172645463325252
    def position(self,n):
        mask=(1<<64)-1
        self.state^=(self.state<<13)&mask
        self.state^=self.state>>7
        self.state^=(self.state<<17)&mask
        return self.state%n


def run(driver,source):
    driver.load(source,fetch(source))
    groups=driver.command("query_document_groups_command")
    outcomes=[]
    output=ROOT/"raw/K1-previous"/(source["corpus"]+".json")
    if output.exists():outcomes=json.loads(output.read_text())
    done={(row["unequal"],row["size"]):row for row in outcomes}
    for unequal in (False,True):
        rng=PreviousStream()
        for n in (2,3,5,10,20,40):
            eligible=[g for g in groups if len(g["documentIds"])>=(max(4*n,20) if unequal else 2*n)]
            if not eligible:continue
            rows=[]
            for index in range(100):
                ids=eligible[index%len(eligible)]["documentIds"].copy()
                stop=len(ids) if unequal else 2*n
                for i in range(stop):
                    j=i+rng.position(len(ids)-i)
                    ids[i],ids[j]=ids[j],ids[i]
                if (unequal,n) in done:continue
                result=keyness(driver,ids[:n],ids[n:stop],source["language"])
                valid=[row for row in result["rows"] if row["low"] is not None and row["high"] is not None]
                rows.append({"keys":result["keyWords"],"tested":len(result["rows"]),"defined":len(valid),
                    "covered":sum(row["low"]<=1<=row["high"] for row in valid)})
            if (unequal,n) in done:continue
            false=sum(row["keys"]>0 for row in rows)
            coverage=cluster_ratio_interval([r["covered"] for r in rows],[r["defined"] for r in rows],26122026) if sum(r["defined"] for r in rows) else None
            value={"corpus":source["corpus"],"size":n,"unequal":unequal,"draws":len(rows),"any_false":false,
                   "wilson":wilson(false,len(rows)),"coverage":coverage,"rows":rows}
            outcomes.append(value)
            write_atomic(output,outcomes)
            print(source["corpus"],n,unequal,false,coverage,flush=True)
    return outcomes


if __name__=="__main__":
    with Driver(ROOT.parent/"target/release/corpuswright-benchmark") as driver:
        for source in sources():
            if source["kind"]=="package" and source["corpus"] in ("british-english","machado","carolina"):
                run(driver,source)
