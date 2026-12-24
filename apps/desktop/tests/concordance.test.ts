import assert from "node:assert/strict";
import { concordanceCollocationCounts, concordanceRangePercent } from "../src/features/analyse/concordance/model.ts";
import { typeKey } from "../src/features/analyse/type-key.ts";

assert.equal(
  concordanceCollocationCounts({ fNode: 120, r1: 1140, n: 309880 }),
  `120 occurrences, ${(1140).toLocaleString()} tokens in the windows, ${(309880).toLocaleString()} tokens outside the query`,
);
assert.equal(
  concordanceCollocationCounts({ fNode: 1, r1: 1, n: 12 }),
  "1 occurrence, 1 token in the windows, 12 tokens outside the query",
);
assert.equal(concordanceRangePercent({ documentsWithHits: 3, selectedDocumentsTotal: 12 }), 25);
assert.equal(concordanceRangePercent({ documentsWithHits: 3, selectedDocumentsTotal: 0 }), 0, "No text selected is no share");

for (const token of ["Don't", "Don’t", "Don‘t", "Donʼt", "Don＇t"]) {
  assert.equal(typeKey(token, false), typeKey("don’t", false), `${token} has the same type with any apostrophe`);
  assert.equal(typeKey(token, true), typeKey("Don't", true));
  assert.notEqual(typeKey(token, true), typeKey("don't", true));
}
assert.equal(typeKey("Cafe\u0301", true), typeKey("Café", true), "A composed and a decomposed letter are one letter");
