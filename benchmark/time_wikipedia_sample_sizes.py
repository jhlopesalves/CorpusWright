import argparse
import json,time
import numpy as np
from pathlib import Path
from driver import Driver,selection
from time_wikipedia_shape import word,SEED,VOCABULARY,TEXTS
ranks=np.arange(1,VOCABULARY+1,dtype=float)
prob=ranks**-1.05;prob/=prob.sum()
dictionary=[word(i) for i in range(VOCABULARY)]
parser=argparse.ArgumentParser()
parser.add_argument("--executable", type=Path, required=True)
executable=parser.parse_args().executable.resolve()
for texts in (4096,6000,10000):
    rng=np.random.default_rng(SEED)
    lengths=np.clip(np.rint(rng.lognormal(np.log(370),.7,TEXTS)),50,2500).astype(int)[:texts]
    tick=time.perf_counter()
    with Driver(executable) as driver:
        driver.call("reset",language="pt")
        for i,length in enumerate(lengths):
            indexes=rng.choice(VOCABULARY,int(length),p=prob)
            driver.call("text",path=f"generated/{i:05d}.txt",text=" ".join(dictionary[j] for j in indexes))
        driver.build(f"generated-timing-{texts}-{SEED}")
        build=time.perf_counter()-tick
        print(json.dumps({"texts":texts,"tokens":int(lengths.sum()),"build_seconds":build}),flush=True)
        for size,ratio in [(20,1.0),(160,1.0),(20,4.0),(160,4.0)]:
            draw=np.random.default_rng(SEED+size).permutation(texts).tolist()
            tick=time.perf_counter()
            # Discard the inferential output; this is execution timing only.
            driver.command("benchmark_keyness_references",query={"a":selection(draw[:size]),"b":selection(draw[size:]),"tokenClass":"alphabetic","language":"pt"},plantSeed=SEED,ratio=ratio)
            print(json.dumps({"texts":texts,"size":size,"ratio":ratio,"seconds":time.perf_counter()-tick}),flush=True)
