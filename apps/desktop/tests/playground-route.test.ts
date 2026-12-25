import test from "node:test";
import assert from "node:assert/strict";
import { format, parse } from "../src/playground/route.ts";

test("a group address retains the open corpus and query", () => {
  const route={id:"british-english",view:"ngrams",query:"[bring] about, sort of",tab:"frequency",group:"en"} as const;
  assert.deepEqual(parse(format(route)),route);
  assert.equal(format({...route,view:"search"}),"#british-english/search/%5Bbring%5D%20about%2C%20sort%20of/frequency");
  assert.equal(parse("#british-english/ngrams/the/statistics")?.group,undefined);
});

test("Key words addresses retain names, view and word, without changing earlier addresses", () => {
  const route={id:"carolina",view:"words",query:"",tab:"keyWords",keyness:{a:"Acórdãos / Câmara",b:"rest",view:"table",word:"decisão"}} as const;
  assert.deepEqual(parse(format(route)),route);
  assert.deepEqual(parse("#carolina/words//types"),{id:"carolina",view:"words",query:"",tab:"types"});
  const base={id:"carolina",view:"words",query:"",tab:"keyWords"} as const;
  assert.deepEqual(parse("#carolina/words//keyWords/garbage"),base);
  assert.deepEqual(parse("#carolina/words//keyWords/"+encodeURIComponent(JSON.stringify({...route.keyness,view:"invalid"}))),base);
  assert.equal(format({...route,view:"search"}),"#carolina/search//keyWords");
});
