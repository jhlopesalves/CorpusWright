"""Reproducible benchmark orchestration, aggregate reports and raw checkpoints."""
import argparse
from collections import Counter
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import random
import statistics
import subprocess
import sys
import time
import tomllib

import numpy as np
import scipy
from scipy.stats import chi2

from driver import Driver, ROOT, selection, keyness
from material import fetch, sources
from reference import measures
from reference.inference import wilson, cluster_ratio_interval

PLAN = tomllib.loads((ROOT / "plan.toml").read_text())
RAW = ROOT / "raw"
RESULTS = ROOT / "results"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT.parent, text=True).strip()


def json_default(value):
    if isinstance(value,np.generic):return value.item()
    raise TypeError(f"Unsupported JSON value: {type(value).__name__}")


def write_atomic(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(body,ensure_ascii=False,allow_nan=False,indent=2,default=json_default)+"\n")
    os.replace(tmp,path)


def metadata(area):
    return {"schema":1,"area":area,"commit":git("rev-parse","HEAD"),
            "plan_sha256":hashlib.sha256((ROOT/"plan.toml").read_bytes()).hexdigest(),
            "core_commit":os.getenv("CORPUSWRIGHT_BENCHMARK_CORE_COMMIT",git("rev-parse","HEAD")),"seed":PLAN["seed"],"python":platform.python_version(),"numpy":np.__version__,
            "scipy":scipy.__version__,"machine":platform.platform(),"logical_cpus":os.cpu_count()}


def scalar_check(checks, name, actual, expected):
    equal = actual==expected if expected is None or isinstance(expected,int) else (
        actual is not None and math.isclose(actual,expected,rel_tol=PLAN["relative_tolerance"],abs_tol=1e-12))
    checks.append({"measure":name,"actual":actual,"expected":expected,"equal":equal})


def synthetic_measures(driver):
    rng=random.Random(PLAN["seed"])
    fixtures=[[["a"]], [["alpha","alpha","beta"],["beta"]],
              [[],["alpha","beta"]], [["alpha"]*120,["beta"]*120],
              [[rng.choice(["alpha","beta","gamma","delta"]) for _ in range(140+i)] for i in range(5)]]
    cases=[]
    for idx, texts in enumerate(fixtures):
        driver.call("reset",language="en")
        for j,text in enumerate(texts):
            driver.call("text",path=f"g{j%2}/t{j}.txt",text=" ".join(text))
        overview=driver.build()
        checks=[]
        counts=measures.frequency(texts)
        scalar_check(checks,"tokens",overview["totalTokens"],sum(counts.values()))
        scalar_check(checks,"types",overview["totalTypes"],len(counts))
        scalar_check(checks,"hapax",overview["lexicalSpectrum"]["hapaxCount"],measures.spectrum(texts)[1])
        scalar_check(checks,"gini",overview["balance"]["gini"],measures.gini([len(t) for t in texts if t]))
        scalar_check(checks,"entropy",overview["frequencyConcentration"]["shannonEntropyBits"],measures.entropy(texts))
        nonempty=[t for t in texts if t]
        for point in overview["vocabularyGrowth"]["meanPoints"]:
            scalar_check(checks,f'growth {point["documents"]}',point["types"],measures.growth(nonempty,point["documents"]))
        long=[t for t in texts if len(t)>=100]
        for field, function in [("mattrMedian",measures.mattr),("mtldMedian",measures.mtld)]:
            vals=[v for t in long if (v:=function(t)) is not None]
            scalar_check(checks,field,overview["lexicalSpectrum"][field],statistics.median(vals) if vals else None)
        rows=driver.command("query_frequency_list_command",query={
            "selection":selection(),"query":"","matchMode":"contains","minimumFrequency":1,
            "tokenClass":"all","hideStopwords":False,"groupBy":"surface","caseFold":True,
            "sortKey":"frequency","sortDirection":"desc","offset":0,"limit":100})["items"]
        ranges=measures.text_range(texts)
        for row in rows:
            word=row["token"]
            scalar_check(checks,word+" frequency",row["frequency"],counts[word])
            scalar_check(checks,word+" range",row["documentFrequency"],ranges[word])
            scalar_check(checks,word+" DP",row["dispersion"],measures.dp([t.count(word) for t in texts],[len(t) for t in texts]))
            scalar_check(checks,word+" relative rate",row["ratePerMillion"],measures.relative_rate(counts[word],sum(counts.values())))
        vmap=driver.command("query_vocabulary_map_command",minimumFrequency=1)
        for ref in vmap["dispersionReferences"]:
            freq=ref["frequency"]
            lengths=[len(t) for t in texts if t]
            scalar_check(checks,f"DP minimum {freq}",ref["lowestDispersion"],measures.dp_minimum(freq,lengths))
            scalar_check(checks,f"DP expectation {freq}",ref["randomDispersion"],measures.dp_expected(freq,lengths))
        cases.append({"fixture":idx,"checks":checks})
    return {"cases":cases,"failures":sum(not check["equal"] for case in cases for check in case["checks"]),
            "checks":sum(len(case["checks"]) for case in cases)}


def token_examples(driver):
    text = ["well-known", "well‐known", "well‑known", "well–known", "well—known",
            "well\u00adknown", "3,14", "1.000", "dá-lo-ei", "va-t'en", "don't", "don’t"]
    return [{"input":s,"tokens":driver.call("tokenize",text=s)} for s in text]


def k1_cell(driver, groups, language, size, unequal, draws, seed, raw_path):
    eligible=[g for g in groups if len(g["documentIds"]) >= (max(4*size,20) if unequal else 2*size)]
    if not eligible:
        return {"draws":0,"reason":"No eligible subcorpus"}
    rng=np.random.default_rng(seed)
    rows=[]
    if raw_path.exists():
        rows=json.loads(raw_path.read_text())
    if len(rows)>draws:
        raise ValueError("Cannot reduce existing draw checkpoint")
    started=time.perf_counter()
    for index in range(draws):
        group=eligible[index%len(eligible)]
        shuffled=rng.permutation(group["documentIds"]).tolist()
        a,b=shuffled[:size],shuffled[size:] if unequal else shuffled[size:2*size]
        if index<len(rows):
            if rows[index]["a"]!=a or rows[index]["b"]!=b:
                raise ValueError("Checkpoint draw differs")
            continue
        start=time.perf_counter()
        result=keyness(driver,a,b,language)
        terms=result["rows"]
        intervals=[r for r in terms if r["low"] is not None and r["high"] is not None]
        evidence=[r["evidence"] for r in terms]
        if "testAvailable" in result:
            from scipy.stats import t
            p_values=2*t.sf(np.sqrt(evidence),min(min(len(a),len(b))-1,19)) if result["testAvailable"] else np.array([])
        else:
            p_values=chi2.sf(evidence,1)
        rows.append({"draw":index,"a":a,"b":b,"group":group["name"],
                     "eligible":len(terms),"keys":sum(r["isKey"] for r in terms),
                     "intervals":len(intervals),
                     "outside":sum(r["low"]>1 or r["high"]<1 for r in intervals),
                     "raw_p":[int(np.count_nonzero(p_values<q)) for q in [.05,.01,.001]],
                     "seconds":time.perf_counter()-start})
        if index%10==0 or index==draws-1:
            write_atomic(raw_path,rows)
    families=sum(row["keys"]>0 for row in rows)
    eligible_count=sum(row["eligible"] for row in rows)
    defined=sum(row["intervals"] for row in rows)
    upper=wilson(families,len(rows))[1]
    per_draw=[1-row["outside"]/row["intervals"] for row in rows if row["intervals"]]
    if defined:
        coverage, bounds=cluster_ratio_interval([row["intervals"]-row["outside"] for row in rows],
                                               [row["intervals"] for row in rows],seed)
    else:
        coverage,bounds=None,None
    return {"draws":len(rows),"subcorpora":len(eligible),"tested_words":eligible_count,
            "families_with_key":families,"family_rate":families/len(rows),
            "family_wilson":wilson(families,len(rows)),
            "criterion_met":bool(families/len(rows)<=PLAN["false_family_limit"] and upper<PLAN["false_family_upper_limit"]),
            "mean_false_keys":sum(row["keys"] for row in rows)/len(rows),
            "median_false_keys":statistics.median(row["keys"] for row in rows),
            "worst_tenth_false_keys":float(np.quantile([row["keys"] for row in rows],.9)),
            "worst_false_keys":max(row["keys"] for row in rows),
            "defined_intervals":defined,"coverage":coverage,"coverage_interval":bounds,
            "coverage_median":statistics.median(per_draw) if per_draw else None,
            "coverage_worst_tenth":float(np.quantile(per_draw,.1)) if per_draw else None,
            "coverage_worst":min(per_draw) if per_draw else None,
            "withheld":eligible_count-defined,"raw_p_count":[sum(row["raw_p"][i] for row in rows) for i in range(3)],
            "seconds":sum(row["seconds"] for row in rows),"elapsed_seconds":time.perf_counter()-started}


def k1(driver, args):
    outcomes=[]
    for source in sources():
        if source["kind"]!="package" or source["corpus"] not in PLAN["development"]:
            continue
        if args.corpus and source["corpus"]!=args.corpus:
            continue
        path=fetch(source)
        driver.load(source,path)
        groups=driver.command("query_document_groups_command")
        for unequal,sizes in [(False,PLAN["protocol"]["sizes_equal"]),(True,PLAN["protocol"]["sizes_unequal"])]:
            for size in sizes:
                seed=PLAN["seed"]+size+1000*unequal
                draws=args.draws or (30 if args.pilot else PLAN["protocol"]["family_draws"])
                name=f'{source["corpus"]}-{int(unequal)}-{size}'
                raw=RAW/"K1"/(name+".json")
                if raw.exists() and not args.resume:
                    raise ValueError(f"Raw checkpoint exists: {name}; use --resume.")
                value=k1_cell(driver,groups,source["language"],size,unequal,draws,seed,raw)
                value.update(corpus=source["corpus"],source_sha256=source["sha256"],size=size,
                             unequal=unequal,seed=seed,material="development")
                outcomes.append(value)
                print(json.dumps(value),flush=True)
                write_atomic(RAW/f"K1-progress-{args.corpus or 'all'}.json",outcomes)
    return outcomes


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--quick",action="store_true")
    p.add_argument("--area",choices=sorted(PLAN["experiment"]))
    p.add_argument("--resume",action="store_true")
    p.add_argument("--list",action="store_true")
    p.add_argument("--pilot",action="store_true")
    p.add_argument("--draws",type=int)
    p.add_argument("--corpus")
    p.add_argument("--scans",type=Path)
    p.add_argument("--treebank")
    p.add_argument("--driver",type=Path,default=ROOT.parent/"target/release/corpuswright-benchmark")
    a=p.parse_args()
    if not (a.area or a.quick or a.list):
        for area in PLAN["experiment"]:
            argv=[sys.executable,str(ROOT/"run.py"),"--area",area]
            if a.resume:argv.append("--resume")
            if a.pilot:argv.append("--pilot")
            if a.draws is not None:argv += ["--draws",str(a.draws)]
            if a.scans is not None:argv += ["--scans",str(a.scans)]
            subprocess.run(argv,check=True)
        subprocess.run([sys.executable,str(ROOT/"collect.py")],check=True)
        return
    if a.list:
        for name,spec in PLAN["experiment"].items():
            print(f'{name}: {spec["question"]}')
        return
    if a.area in {"T1","T2","T3"}:
        from material import prepare_ocr_release
        os.environ["CORPUSWRIGHT_OCR_DIR"]=str(prepare_ocr_release())
    if a.area=="X2":
        from parity import run
        wasm=ROOT/"material/wasm/corpuswright_web.js"
        if not wasm.exists():
            wasm.parent.mkdir(parents=True,exist_ok=True)
            subprocess.run(["cargo","build","--locked","--release","-p","corpuswright-web","--target","wasm32-unknown-unknown"],cwd=ROOT.parent,check=True)
            subprocess.run(["wasm-bindgen","--target","nodejs","--out-dir",str(wasm.parent),str(ROOT.parent/"target/wasm32-unknown-unknown/release/corpuswright_web.wasm")],check=True)
        write_atomic(RAW/"X2.json",run())
        return
    with Driver(a.driver) as driver:
        if a.quick or a.area=="M1":
            result=synthetic_measures(driver)
            print(json.dumps(result,indent=2,ensure_ascii=False))
            if a.quick:
                actual=[{"fixture":case["fixture"],**{k:v for k,v in check.items() if k!="equal"}} for case in result["cases"] for check in case["checks"] if not check["equal"]]
                known=json.loads((ROOT/"known-exact-failures.json").read_text())["synthetic_current"]
                if actual!=known:
                    raise SystemExit("Exact-measure regression: observed discrepancy set differs from the recorded baseline.")
                print("Known exact discrepancies:",len(actual))
                # Explicitly exercise the reference cases and the direction
                # counterexample, which is a known model/display disagreement.
                import unittest
                tests=unittest.defaultTestLoader.discover(str(ROOT/"reference"),pattern="test_reference.py")
                if not unittest.TextTestRunner(verbosity=1).run(tests).wasSuccessful():
                    sys.exit(1)
                from keyness_experiments import matrix
                witness=matrix(driver,[100]*9+[100000]+[1000]*10,[True]*10+[False]*10,[[10]*9+[0]+[10]*10],True)["rows"][0]
                if not (witness["row"]["ratio"]<1 and witness["fitted"]["rate_a"]>witness["fitted"]["rate_b"]):
                    raise SystemExit("Directional counterexample changed.")
                print("Quick checks complete; known exact discrepancy and directional disagreement remain visible.")
                return
            write_atomic(RAW/"M1-synthetic.json",{**metadata("M1"),"result":result})
            from descriptive import whole_corpus
            for source in sources():
                if source["kind"]=="package" and source["corpus"] in PLAN["development"] and (not a.corpus or source["corpus"]==a.corpus):
                    corpus=whole_corpus(driver,source,scalar_check)
                    from dispersion import run as dispersion_run
                    write_atomic(RAW/"M1"/(source["corpus"]+"-dispersion.json"),dispersion_run(driver,source))
                    write_atomic(RAW/"M1"/(source["corpus"]+".json"),corpus)
                    print(json.dumps(corpus),flush=True)
        elif a.area=="T1":
            from ocr import run_development,run_held
            from material import prepare_ocr_release
            prepare_ocr_release()
            if a.scans is not None:
                print(json.dumps(run_development(driver,a.scans,PLAN["seed"],resume=a.resume)),flush=True)
            else:
                print("Exact development OCR requires the original checksum-pinned archive. The source manifest gives the public addresses; no substitute transcription is scored.")
            from acquire_scans import prepare_pinned
            prepare_pinned()
            print(json.dumps(run_held(driver,PLAN["seed"],resume=a.resume)),flush=True)
            from ocr_error_types import errors
            write_atomic(RAW/"T1-error-types.json",errors())
        elif a.area=="U2":
            from annotation import run_treebank
            from material import prepare_treebanks
            prepare_treebanks()
            for record in json.loads((ROOT/"treebank-sources.json").read_text()):
                if a.treebank and a.treebank not in record["repository"]:continue
                result=run_treebank(driver,record,PLAN["seed"])
                if record["purpose"]=="training":print(json.dumps(result,ensure_ascii=False),flush=True)
                else:print(record["repository"],"held-out result saved; not examined",flush=True)
        elif a.area=="M2":
            from collocates import exact
            from collocate_study import run as study,planted_recovery
            result=exact(driver,scalar_check)
            write_atomic(RAW/"M2-exact.json",{**metadata("M2"),"result":result})
            print(json.dumps({"checks":result["checks"],"failure_count":len(result["failures"])}))
            for src in sources():
                if src["kind"]=="package" and src["corpus"] in PLAN["development"] and (not a.corpus or a.corpus==src["corpus"]):
                    measured=study(driver,src,PLAN["seed"],draws=a.draws or 1000)
                    write_atomic(RAW/"M2"/(src["corpus"]+".json"),measured)
                    planted=planted_recovery(driver,src,PLAN["seed"],[x["query"] for x in measured["queries"]])
                    write_atomic(RAW/"M2"/(src["corpus"]+"-planted.json"),planted)
        elif a.area=="M3":
            from ngrams import exact_sequences, coverage, real_prediction
            result=exact_sequences(driver,scalar_check)
            write_atomic(RAW/"M3-exact.json",{**metadata("M3"),"result":result})
            for size in PLAN["experiment"]["M3"]["sizes"]:
                for design in PLAN["experiment"]["M3"]["designs"]:
                    for concentrated in [False,True]:
                        label=f"{size}-{design}-{int(concentrated)}"
                        output=RAW/"M3"/(label+".json")
                        target=a.draws or (10 if a.pilot else 1000)
                        prior=json.loads(output.read_text())["raw"] if output.exists() and a.resume else []
                        if len(prior)>=target: continue
                        value,rows=coverage(driver,size,design,concentrated,target,PLAN["seed"]+size,prior)
                        write_atomic(output,{**metadata("M3"),"result":value,"raw":rows})
                        print(json.dumps(value),flush=True)
            for src in sources():
                if src["kind"]=="package" and src["corpus"] in PLAN["development"] and (not a.corpus or a.corpus==src["corpus"]):
                    write_atomic(RAW/"M3-real"/(src["corpus"]+".json"),real_prediction(driver,src,PLAN["seed"]))
        elif a.area in {"T2","T3","T4","U1","U3","U4","X1","X3"}:
            if a.area=="T2":
                from damage import run
                if not (RAW/"manual-annotation.csv").exists():
                    subprocess.run([sys.executable,str(ROOT/"manual_sheet.py")],check=True)
                run(driver,PLAN["seed"],pilot=a.pilot,resume=a.resume)
            elif a.area=="T3":
                from extraction import run
                write_atomic(RAW/"T3.json",run(driver))
            elif a.area=="T4":
                from cleaning import run
                write_atomic(RAW/"T4.json",run(driver))
            elif a.area in {"U1","U3"}:
                from units import run
                from material import prepare_treebanks
                prepare_treebanks()
                write_atomic(RAW/"U1-token-examples.json",token_examples(driver))
                if a.area=="U1" and not a.treebank:
                    from hyphens import run as hyphen_test
                    write_atomic(RAW/"U1-hyphens.json",hyphen_test(driver))
                for bank in json.loads((ROOT/"treebank-sources.json").read_text()):
                    if bank["purpose"]=="training" and (not a.treebank or a.treebank in bank["repository"]):
                        write_atomic(RAW/"U1-U3"/(bank["repository"].split("/")[-1]+".json"),run(driver,bank))
            elif a.area=="U4":
                from lemmas import run
                for src in sources():
                    if src["kind"]=="annotation" and (not a.corpus or a.corpus==src["corpus"]):
                        write_atomic(RAW/"U4"/(src["corpus"]+".json"),run(src))
            elif a.area=="X1":
                from propagation import run
                for src in sources():
                    if src["kind"]=="package" and src["corpus"] in PLAN["development"] and (not a.corpus or a.corpus==src["corpus"]):
                        write_atomic(RAW/"X1"/(src["corpus"]+".json"),run(driver,src,PLAN["seed"]))
            elif a.area=="X3":
                from cost import run
                for size in PLAN["experiment"]["X3"]["sizes"]:
                    write_atomic(RAW/f"X3-{size}.json",run(size,"scale"))
                write_atomic(RAW/"X3-types-100000.json",run(100000,"types"))
                from cost import previews_batch
                source=next(s for s in sources() if s["kind"]=="package" and s["corpus"]=="british-english")
                write_atomic(RAW/"X3-previews.json",previews_batch(driver,source))
                if os.environ.get("CHROME_BIN"):
                    subprocess.run([sys.executable,str(ROOT/"profile_fixture.py")],check=True)
                    subprocess.run(["node",str(ROOT/"plot_profile.mjs")],check=True)
        elif a.area in {"K8","K9"}:
            from shuffles import run as run_shuffles
            from parts import run as run_parts
            for source in sources():
                if source["kind"]!="package" or source["corpus"] not in PLAN["development"] or (a.corpus and source["corpus"]!=a.corpus):continue
                value=run_shuffles(driver,source,PLAN["seed"],a.draws or 1000) if a.area=="K8" else run_parts(driver,source,PLAN["seed"],a.draws or (10 if a.pilot else 300))
                write_atomic(RAW/a.area/(source["corpus"]+".json"),{**metadata(a.area),"result":value})
                print(source["corpus"],a.area,"finished",flush=True)
                if a.area=="K9":
                    from parts_extras import run as extra
                    write_atomic(RAW/"K9-extra"/(source["corpus"]+".json"),extra(driver,source,PLAN["seed"],a.draws or 300))
                    from parts_dependence import run as dependency
                    write_atomic(RAW/"K9-dependence"/(source["corpus"]+".json"),dependency(driver,source,10 if not a.pilot else 3))
        elif a.area in {"K2","K3","K4","K5","K6","K7"}:
            from keyness_experiments import corpus_counts,generated,planted,direction,dependent_files,dominant,shrink_prediction
            for source in sources():
                if source["kind"]!="package" or (a.area!="K6" and source["corpus"] not in PLAN["development"]) or (a.corpus and source["corpus"]!=a.corpus):
                    continue
                if a.area=="K6" and a.resume and (RAW/"K6"/(source["corpus"]+".json")).exists(): continue
                length,counts,words,groups,stream=corpus_counts(driver,source)
                if a.area=="K6":
                    results=direction(driver,length,counts,words,groups)
                    write_atomic(RAW/"K6"/(source["corpus"]+".json"),{**metadata("K6"),"comparisons":results})
                elif a.area=="K2":
                    for n in PLAN["protocol"]["sizes_equal"]:
                        for scenario in ["negative_binomial","lognormal","zero_inflated","different_dispersion","length_dependent"]:
                            result=generated(driver,length,counts,n,scenario,a.draws or (10 if a.pilot else 1000),PLAN["seed"]+n)
                            write_atomic(RAW/"K2"/f'{source["corpus"]}-{n}-{scenario}.json',{**metadata("K2"),"result":result})
                            print(source["corpus"],n,scenario,result["summary"],flush=True)
                elif a.area=="K4":
                    result=dependent_files(driver,length,counts,words,groups,stream,a.draws or (10 if a.pilot else 1000),PLAN["seed"])
                    write_atomic(RAW/"K4"/(source["corpus"]+".json"),{**metadata("K4"),"result":result})
                    print(source["corpus"],"K4",result.get("draws"),flush=True)
                elif a.area=="K5":
                    result=dominant(driver,length,counts,words,groups)
                    write_atomic(RAW/"K5"/(source["corpus"]+".json"),{**metadata("K5"),"result":result})
                    print(source["corpus"],"K5",result.get("texts"),flush=True)
                elif a.area=="K7":
                    result=shrink_prediction(driver,length,counts,groups,a.draws or (2 if a.pilot else 8),PLAN["seed"])
                    write_atomic(RAW/"K7"/(source["corpus"]+".json"),{**metadata("K7"),"result":result})
                    print(source["corpus"],"K7",len(result),flush=True)
                    from shrink_simulation import run as shrink_test
                    write_atomic(RAW/"K7-simulation"/(source["corpus"]+".json"),shrink_test(driver,source,a.draws or 30))
                elif a.area=="K3":
                    for n in PLAN["protocol"]["sizes_equal"]:
                        for ratio in PLAN["experiment"]["K3"]["ratios"]:
                            result=planted(driver,length,counts,groups,n,ratio,a.draws or (10 if a.pilot else 1000),PLAN["seed"]+n)
                            write_atomic(RAW/"K3"/f'{source["corpus"]}-{n}-{ratio}.json',{**metadata("K3"),"result":result})
                            print(source["corpus"],n,ratio,result.get("summary"),flush=True)
        elif a.area=="K1":
            result=k1(driver,a)
            write_atomic(RAW/f"K1-aggregate-{a.corpus or 'all'}.json",{**metadata("K1"),"cells":result})
            if not a.corpus:
                for name in PLAN["development"]:
                    write_atomic(RAW/f"K1-aggregate-{name}.json",{**metadata("K1"),"cells":[r for r in result if r["corpus"]==name]})
            from family_bands import run as bands
            for source in sources():
                if source["kind"]=="package" and source["corpus"] in PLAN["development"] and (not a.corpus or source["corpus"]==a.corpus):
                    write_atomic(RAW/"K1-bands"/(source["corpus"]+".json"),bands(driver,source))
        else:
            p.error("This experiment runner is not yet implemented")


if __name__=="__main__":
    main()
