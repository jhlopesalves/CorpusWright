"""Hand-computable and independently enumerated examples."""
import math
import unittest

import numpy as np

import inference as i
import measures as m


class ReferenceTests(unittest.TestCase):
    def test_counts_and_dispersion(self):
        corpus=[["a","a","b"],["b"]]
        self.assertEqual(m.frequency(corpus),{"a":2,"b":2})
        self.assertEqual(m.text_range(corpus),{"a":1,"b":2})
        self.assertAlmostEqual(m.dp([2,0],[3,1]),.25)
        self.assertAlmostEqual(m.dp([0,2],[3,1]),.75)
        self.assertIsNone(m.dp([0,0],[3,1]))
        for sizes in ([2,3,4],[0,1,5],[1,1,1]):
            for total in range(1,7):
                self.assertAlmostEqual(m.dp_minimum(total,sizes),
                                       m.brute_dp_minimum(total,sizes))
        self.assertAlmostEqual(m.dp_expected(1,[1,1]),.5)
        self.assertAlmostEqual(m.dp_expected(2,[1,1]),.25)

    def test_diversity_and_rank(self):
        corpus=[["a","a","b"],["b"]]
        self.assertEqual(m.gini([3,1]),.25)
        self.assertEqual(m.ttr(corpus[0]),2/3)
        self.assertEqual(m.mattr(corpus[0],2),.75)
        self.assertIsNone(m.mattr(corpus[0],100))
        self.assertEqual(m.mtld(["a","a","a","a"]),2)
        self.assertEqual(m.spectrum(corpus),{2:2})
        self.assertEqual(m.ranked_frequencies(corpus),[2,2])
        self.assertEqual(m.entropy(corpus),1)
        for k in range(3):
            self.assertAlmostEqual(m.growth(corpus,k),m.brute_growth(corpus,k))
        self.assertEqual(m.relative_rate(3,100,10_000),300)
        self.assertIsNone(m.relative_rate(3,0))

    def test_sequences_and_windows(self):
        self.assertEqual(m.sequences([["a","a","a"],["a","a"]],2),{("a","a"):3})
        inside,outside=m.window_counts([["a","q","x","q","b","z"]],["q"],1,1)
        self.assertEqual(inside,{"a":1,"x":1,"b":1})
        self.assertEqual(outside,{"z":1})
        score=m.collocation_scores(2,4,4,8)
        self.assertEqual(score["expected"],2)
        self.assertEqual(score["g2"],0)
        self.assertEqual(score["log_ratio"],0)
        self.assertEqual(m.association(2,2,2,4),{"mi":1,"logdice":14})

    def test_interval_and_multiple_testing(self):
        self.assertAlmostEqual(i.log_rate_variance([2,0],[1000,1000]),1)
        self.assertIsNone(i.jackknife_log_variance([2,0],[1000,1000]))
        self.assertIsNone(i.independent_ratio_interval([1],[10],[2],[10]))
        self.assertIsNone(i.independent_ratio_interval([1,1],[10,10],[2,2],[10,10]))
        np.testing.assert_allclose(i.bh([.01,.04,.03]),[.03,.04,.04])
        self.assertEqual(i.nb_rate([1,2],[10,20],0),.1)
        self.assertAlmostEqual(i.nb_rate([1,2],[10,20],.5),.1)
        x=i.wilson(0,100)
        self.assertAlmostEqual(x[0],0)
        self.assertAlmostEqual(x[1],.0369934982)


if __name__ == "__main__":
    unittest.main()
