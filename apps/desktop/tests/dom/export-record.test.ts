import { expect, it } from "vitest";
import { cleaningNames, documentNote, selectionRecord, localDate, documentRate, dpMeaning, dpNote } from "../../src/features/result-export/record";
import { createDefaultCleaningConfig } from "../../src/app/cleaning-defaults";
import { WHOLE_CORPUS } from "../../src/features/analyse/scope/choice";

it("uses active screen names rather than serialising cleaning settings", () => {
  const config=createDefaultCleaningConfig();
  expect(cleaningNames(config)).toBe("None");
  config.normalize_unicode=true;
  config.remove_url_only_lines=true;
  expect(cleaningNames(config)).toBe("Normalise Unicode; URLs");
  config.replace_patterns=[{pattern:"&lt;",replacement:"<"},{pattern:"<br>",replacement:" "},{pattern:"x",replacement:"y"}];
  expect(cleaningNames(config)).toBe("Normalise Unicode; URLs; Convert HTML entities and line breaks (&lt;, <br>); Replace “x” with “y”");
});
it("does not list the text numbers of a named subcorpus",()=>{
  const scope={...WHOLE_CORPUS,ids:new Set([0,2]),subcorpus:1,name:"Science"};
  expect(selectionRecord(scope)).toEqual([["Selection","Science"]]);
  expect(selectionRecord({...scope,subcorpus:null,name:null})).toEqual([["Selection","Selected texts"],["Text numbers","1, 3"]]);
});
it("uses a short document note instead of the complete record",()=>{
  const note=documentNote([["Corpus","British English 1.1.0"],["Texts","522"],["Tokens","2164758"],["Checksum of the corpus (SHA-256)","secret-not-in-note"],["Cleaning settings","None"],["Program","CorpusWright 1.0"],["Address of this result","https://example.test/"]],["First 20 rows. Occurrences, descending."],new Date(2026,11,29,23,45));
  expect(note).toBe("British English 1.1.0. 522 texts, 2,164,758 tokens. First 20 rows. Occurrences, descending. CorpusWright 1.0, 29 December 2026.");
});

it("takes the date from the local calendar",()=>{
  expect(localDate(new Date(2026,11,29,23,45))).toBe("2026-12-29");
});

it("formats Word rates consistently without changing the data or repeating DP in the record",()=> {
  expect([5722.4,100.1,99.123,4.2,.001234,0].map(documentRate)).toEqual(["5,722","100","99.1","4.20","0.00123","0.00"]);
  expect(dpNote).toBe("DP: deviation of proportions, near 0 when occurrences follow the lengths of the texts and near 1 when they are concentrated in few texts. DP can be high at low frequencies under random placement. Random DP is the mean at the same frequency and text lengths under independent placement with replacement.");
  expect(dpMeaning).not.toContain("DP:");
});
