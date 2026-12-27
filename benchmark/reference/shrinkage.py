"""Independent normal-mixture empirical Bayes reference (Stephens 2017).

The finite mixture grid and iteration budget match the declared estimator,
but EM uses SciPy log normal densities and vectorised posterior moments.
"""
import numpy as np
from scipy.special import logsumexp


def shrink(observed,variance,steps=90):
    observed=np.asarray(observed,dtype=float)
    variance=np.asarray(variance,dtype=float)
    grid=np.r_[0., (.06*2**(.55*np.arange(15)))**2]
    v=variance[:,None]+grid
    with np.errstate(divide="ignore",invalid="ignore"):
        kernel=-.5*(observed[:,None]**2/v+np.log(v))
    zero=(v==0)
    kernel[zero]=-np.inf
    kernel[zero & (observed[:,None]==0)]=0.
    exact_zero=(variance==0)&(observed==0)
    kernel[exact_zero,1:]=-np.inf
    log_weights=np.full(len(grid),-np.log(len(grid)))
    for _ in range(steps):
        log_joint=kernel+log_weights
        posterior=np.exp(log_joint-logsumexp(log_joint,axis=1,keepdims=True))
        log_weights=np.log(np.maximum(posterior.mean(axis=0),1e-300))
    log_joint=kernel+log_weights
    posterior=np.exp(log_joint-logsumexp(log_joint,axis=1,keepdims=True))
    with np.errstate(divide="ignore",invalid="ignore"):
        fraction=np.divide(grid,v,out=np.zeros_like(v),where=v>0)
    means=fraction*observed[:,None]
    mean=(posterior*means).sum(axis=1)
    spread=np.maximum(0,(posterior*(fraction*variance[:,None]+means**2)).sum(axis=1)-mean**2)
    mean[variance==0]=observed[variance==0]
    spread[variance==0]=0
    return mean,mean-1.96*np.sqrt(spread),mean+1.96*np.sqrt(spread)


def observed_and_variance(a,na,b,nb,pseudocount=.5):
    pa=a.sum(axis=1);pb=b.sum(axis=1)
    r1=pa/na.sum();r2=pb/nb.sum()
    def variance(y,n,k,r):
        sq=((y-r[:,None]*n)**2).sum(axis=1)
        return np.where(k>0,len(n)/(len(n)-1)*sq/np.maximum(k,1)**2,2.)
    vari=(variance(a,na,pa,r1)+variance(b,nb,pb,r2))/np.log(2)**2
    log=np.log2((np.maximum(pa,pseudocount)/na.sum())/(np.maximum(pb,pseudocount)/nb.sum()))
    return log,vari
