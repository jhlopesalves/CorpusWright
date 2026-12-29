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
  const route={id:"carolina",view:"keyness",query:"",tab:"words",keyness:{a:"Acórdãos / Câmara",b:"rest",view:"table",word:"decisão"}} as const;
  assert.deepEqual(parse(format(route)),route);
  // Key words was a tab of Words until version 0.1.0-beta.4.
  assert.deepEqual(parse("#carolina/words//keyWords/"+encodeURIComponent(JSON.stringify(route.keyness))),route);
  const parts={...route,tab:"parts",keyness:{...route.keyness,part:"PRON"}} as const;
  assert.deepEqual(parse(format(parts)),parts);
  assert.equal(parse("#carolina/keyness//parts/"+encodeURIComponent(JSON.stringify({...route.keyness,part:"<b>"})))?.keyness?.part,undefined);
  assert.deepEqual(parse("#carolina/words//types"),{id:"carolina",view:"words",query:"",tab:"types"});
  const base={id:"carolina",view:"keyness",query:"",tab:"words"} as const;
  assert.deepEqual(parse("#carolina/words//keyWords/garbage"),base);
  assert.deepEqual(parse("#carolina/words//keyWords/"+encodeURIComponent(JSON.stringify({...route.keyness,view:"invalid"}))),base);
  assert.equal(format({...route,view:"search"}),"#carolina/search//words");
});

test("Key words addresses preserve the ratio and additional rate", () => {
  const base={id:"carolina",view:"keyness",query:"",tab:"words",keyness:{a:"A",b:"B",view:"estimates",word:"decisão"}} as const;
  for(const rate of ["10000","100000","1000000"] as const){
    const route={...base,keyness:{...base.keyness,ratioKind:"shrunken" as const,rate}};
    assert.deepEqual(parse(format(route)),route);
  }
  assert.deepEqual(parse(format(base)),base);
  const invalid=JSON.stringify({...base.keyness,ratioKind:"invalid",rate:"42"});
  assert.deepEqual(parse("#carolina/keyness//words/"+encodeURIComponent(invalid)),base);
});
