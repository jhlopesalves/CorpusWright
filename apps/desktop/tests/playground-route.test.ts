import test from "node:test";
import assert from "node:assert/strict";
import { format, parse } from "../src/playground/route.ts";

test("a group address retains the open corpus and query", () => {
  const route={id:"british-english",view:"ngrams",query:"[bring] about, sort of",tab:"frequency",group:"en"} as const;
  assert.deepEqual(parse(format(route)),route);
  assert.equal(format({...route,view:"search"}),"#british-english/search/%5Bbring%5D%20about%2C%20sort%20of/frequency");
  assert.equal(parse("#british-english/ngrams/the/statistics")?.group,undefined);
});
