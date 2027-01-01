"""Structural degeneracy in the independent part-of-speech reference."""
import unittest
import numpy as np
from parts_extras import estimate

class ReferenceTests(unittest.TestCase):
    def test_exact_proportional_sides_have_no_comparison(self):
        a=np.array([[29,71]]*15)
        for b in (a,a*3):
            low,high,key,p=estimate(a,b)
            self.assertTrue(np.isnan(low).all() and np.isnan(high).all() and np.isnan(p).all())
            self.assertFalse(key.any())
    def test_constant_and_variable_side_have_defined_intervals(self):
        a=np.array([[29,71]]*15)
        b=a.copy()
        b[0]=[30,70]
        lo,hi,_,p=estimate(a,b)
        self.assertTrue(np.isfinite(lo).all() and np.isfinite(hi).all() and np.isfinite(p).all())
        self.assertTrue((hi>lo).all())
    def test_zeros_and_single_occurrence_bearing_text(self):
        a=np.array([[0,0],[29,71],[0,100],[0,100],[0,100],[0,100],[0,100]])
        b=np.array([[29,71]]*15)
        lo,hi,_,p=estimate(a,b)
        self.assertTrue(np.isnan(lo[0]) and np.isnan(p[0]))
        self.assertTrue(np.isfinite(lo[1]))
        lo,hi,_,p=estimate(np.zeros_like(a),b)
        self.assertTrue(np.isnan(lo).all() and np.isnan(p).all())

if __name__=="__main__":unittest.main()
