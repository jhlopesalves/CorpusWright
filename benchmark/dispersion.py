"""Independent references for every reported DP reference frequency."""
import math
import numpy as np
from scipy.stats import binom
from corpora import tokenised
from material import fetch
from reference.measures import dp_minimum


def run(driver,source):
    driver.load(source,fetch(source))
    sizes=[len(tokens) for _,tokens in tokenised(driver,source) if tokens]
    p=np.asarray(sizes)/sum(sizes)
    refs=driver.command("query_vocabulary_map_command",minimumFrequency=1)["dispersionReferences"]
    errors=[];max_rel=0.;max_abs=0.
    for r in refs:
        f=r["frequency"]
        expected=float(np.sum(p*(1-p)*binom.pmf(np.floor(f*p),f-1,p)))
        minimum=dp_minimum(f,sizes)
        for label,actual,target in [("minimum",r["lowestDispersion"],minimum),("expected",r["randomDispersion"],expected)]:
            abs_delta=abs(actual-target);rel_delta=abs_delta/max(abs(actual),abs(target),1e-300)
            max_rel=max(max_rel,rel_delta);max_abs=max(max_abs,abs_delta)
            if not math.isclose(actual,target,rel_tol=1e-9,abs_tol=1e-12):
                errors.append({"frequency":f,"measure":label,"actual":actual,"reference":target})
    return {"corpus":source["corpus"],"checked":2*len(refs),"max_absolute":max_abs,"max_relative":max_rel,"errors":errors}
