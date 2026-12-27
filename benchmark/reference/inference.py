"""Independent estimators, from Methods and the cited mathematical definitions."""
import math
from typing import Sequence

import numpy as np
from scipy.optimize import brentq
from scipy.stats import chi2, norm, t
from scipy.special import gammaln


def wilson(successes: int, trials: int) -> tuple[float, float]:
    if not 0 <= successes <= trials or trials == 0:
        raise ValueError("invalid count")
    p = successes/trials
    z = norm.ppf(.975)
    d = 1 + z*z/trials
    midpoint = (p + z*z/(2*trials))/d
    half = z*math.sqrt(p*(1-p)/trials + z*z/(4*trials**2))/d
    return max(0., midpoint-half), min(1., midpoint+half)


def cluster_ratio_interval(numerators: Sequence[float], denominators: Sequence[float],
                           seed: int, replicates: int = 10_000):
    x, n = np.asarray(numerators), np.asarray(denominators)
    if len(x) != len(n) or np.any(n < 0) or not n.sum():
        raise ValueError("invalid units or denominator")
    estimate = float(x.sum()/n.sum())
    if len(x) < 10:
        return estimate, None
    rng = np.random.default_rng(seed)
    distributions = []
    for start in range(0, replicates, 100):
        indices = rng.integers(len(x), size=(min(100, replicates-start),len(x)))
        sums = n[indices].sum(axis=1)
        ratio = np.divide(x[indices].sum(axis=1), sums,
                          out=np.full(len(sums), np.nan), where=sums>0)
        distributions.extend(ratio[np.isfinite(ratio)])
    return estimate, np.quantile(distributions, [.025,.975]).tolist() if distributions else None


def paired_bootstrap(before, after, seed, replicates=10_000):
    d = np.asarray(after)-np.asarray(before)
    if len(d) < 10:
        return float(d.mean()), None
    rng = np.random.default_rng(seed)
    means = [d[rng.integers(len(d),size=len(d))].mean() for _ in range(replicates)]
    return float(d.mean()), np.quantile(means,[.025,.975]).tolist()


def log_rate_variance(counts, exposures):
    c, n = np.array(counts,dtype=float), np.array(exposures,dtype=float)
    if len(c)<2 or c.sum()<=0 or n.sum()<=0:
        return None
    rate = c.sum()/n.sum()
    return float(len(c)/(len(c)-1)*np.sum((c-rate*n)**2)/c.sum()**2)


def jackknife_log_variance(counts, exposures):
    c, n = np.array(counts,dtype=float), np.array(exposures,dtype=float)
    if len(c)<2 or np.any(c.sum()-c<=0) or np.any(n.sum()-n<=0):
        return None
    omitted = np.log((c.sum()-c)/(n.sum()-n))
    return float((len(c)-1)*np.var(omitted))


def independent_ratio_interval(a, na, b, nb, *, jackknife=False):
    if not sum(a) or not sum(b) or not sum(na) or not sum(nb):
        return None
    variance = jackknife_log_variance if jackknife else log_rate_variance
    va, vb = variance(a, na), variance(b, nb)
    if va is None or vb is None or va+vb==0:
        return None
    critical = 1.96
    if jackknife:
        degrees = (va+vb)**2/(va**2/(len(a)-1)+vb**2/(len(b)-1))
        critical = t.ppf(.975,degrees)
    ratio = (sum(a)/sum(na))/(sum(b)/sum(nb))
    return [ratio*math.exp(-critical*math.sqrt(va+vb)),
            ratio*math.exp(critical*math.sqrt(va+vb))]


def nb_rate(counts, exposures, dispersion):
    """Solve the NB2 score using SciPy's bracketed scalar root finder."""
    y, n = np.asarray(counts,dtype=float), np.asarray(exposures,dtype=float)
    if not y.sum():
        return 0.
    if dispersion==0:
        return float(y.sum()/n.sum())
    upper = max(y/n)
    def score(r):
        return np.sum((y-r*n)/(1+dispersion*r*n))
    return float(brentq(score,0,upper,xtol=1e-15))


def nb_log_likelihood(y, n, rate, dispersion):
    y, mu = np.asarray(y,dtype=float), np.asarray(n,dtype=float)*rate
    if not rate:
        return 0. if not y.sum() else -math.inf
    k=1/dispersion
    return float(np.sum(gammaln(y+k)-gammaln(k)-gammaln(y+1)
                        + k*np.log(k/(k+mu)) + y*np.log(mu/(k+mu))))


def likelihood_ratio(y, n, group, grid):
    y,n,group = np.asarray(y),np.asarray(n),np.asarray(group,dtype=bool)
    null, alternative = [], []
    for dispersion in grid:
        r=nb_rate(y,n,dispersion)
        null.append(nb_log_likelihood(y,n,r,dispersion))
        ra,rb=nb_rate(y[group],n[group],dispersion),nb_rate(y[~group],n[~group],dispersion)
        alternative.append((nb_log_likelihood(y[group],n[group],ra,dispersion)
                           +nb_log_likelihood(y[~group],n[~group],rb,dispersion),ra,rb,dispersion))
    alt,ra,rb,dispersion=max(alternative)
    statistic=max(0,2*(alt-max(null)))
    return {"statistic":statistic,"p":float(chi2.sf(statistic,1)),
            "fitted_a":ra,"fitted_b":rb,"dispersion":dispersion}


def bh(p):
    p=np.asarray(p,dtype=float)
    order=np.argsort(p,kind="stable")
    ranked=p[order]*len(p)/np.arange(1,len(p)+1)
    q=np.empty_like(p)
    q[order]=np.minimum(1,np.minimum.accumulate(ranked[::-1])[::-1])
    return q
