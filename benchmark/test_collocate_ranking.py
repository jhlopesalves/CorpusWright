"""The cutoff follows the same secondary keys as the application."""
import unittest
import numpy as np
from collocate_study import top_ranked

class RankingTests(unittest.TestCase):
    def test_alphabetical_tie(self):
        score=np.ones(21)
        counts=np.full(21,5)
        frequency=np.full(21,8)
        self.assertEqual(top_ranked(score,score>0,counts,frequency),set(range(20)))

    def test_counts_resolve_equal_scores_in_each_draw(self):
        scores=np.ones((2,21))
        counts=np.full((2,21),5)
        frequencies=np.full((2,21),8)
        counts[0,0]=4
        frequencies[1,1]=7
        self.assertEqual(top_ranked(scores,scores>0,counts,frequencies),
                         [set(range(1,21)),set(range(21))-{1}])

    def test_ineligible_and_nonfinite_scores_stay_out(self):
        scores=np.array([5.,np.nan,10.,2.])
        eligible=np.array([True,True,False,True])
        self.assertEqual(top_ranked(scores,eligible,np.ones(4),np.ones(4)),{0,3})

    def test_exact_shares_ignore_rounding_but_not_missing_scores(self):
        # 19 strictly greater shares, then two equal exact fractions. The
        # secondary co-occurrence count chooses beta even with lower rounded MI.
        c=np.array([10]*19+[5,15]); f=np.array([11]*19+[7,21])
        scores=np.array([2.]*19+[.5501970825604797,.5501970825604795])
        self.assertEqual(top_ranked(scores,np.ones(21,dtype=bool),c,f,True),set(range(19))|{20})
        scores[-1]=np.nan
        self.assertEqual(top_ranked(scores,np.ones(21,dtype=bool),c,f,True),set(range(20)))

if __name__=="__main__":unittest.main()
