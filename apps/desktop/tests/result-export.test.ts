import assert from "node:assert/strict";
import { test } from "node:test";
import { lineRowChoices, sampleIndices, wordRowChoices } from "../src/features/result-export/options.ts";

test("documents are short and data defaults to the entire result", () => {
  assert.equal(wordRowChoices(53869).doc[0].count, 20);
  assert.equal(wordRowChoices(53869).data[0].count, 53869);
  assert.equal(lineRowChoices(38).doc[2].value, "sample");
  assert.equal(lineRowChoices(38).data[0].count, 38);
});

test("seeded line samples are reproducible, distinct and in result order", () => {
  const a=sampleIndices(38,10,1);
  assert.equal(a.length,10);
  assert.equal(new Set(a).size,10);
  assert(a.every(i=>i>=0&&i<38));
  assert.deepEqual(a,[...a].sort((a,b)=>a-b));
  assert.deepEqual(a,sampleIndices(38,10,1));
  assert.notDeepEqual(a,sampleIndices(38,10,2));
});
