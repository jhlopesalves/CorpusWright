import assert from "node:assert/strict";
import test from "node:test";
import { RowHeights } from "../src/features/prepare/screen/row-heights.ts";

test("virtual positions remain accurate after measuring wrapped and labelled lines", () => {
  const heights = new RowHeights(100_000, 24);
  assert.equal(heights.rowAt(24 * 99_999), 99_999);
  assert.equal(heights.measure(4, 96), true);
  assert.equal(heights.measure(4, 96), false);
  assert.equal(heights.offset(5), 192);
  assert.equal(heights.rowAt(191), 4);
  assert.equal(heights.rowAt(192), 5);
  assert.equal(heights.offset(100_000), 2_400_072);
  assert.equal(heights.rowAt(2_400_072), 99_999);
});
