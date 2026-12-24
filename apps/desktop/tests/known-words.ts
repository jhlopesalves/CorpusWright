/**
 * What the core says of the words of `known-texts.ts`: their stems, and an annotation made by rule.
 * The stems were recorded from the core. A word that is its own stem is not listed.
 */
import { knownTexts } from "./known-texts.js";

export const STEMS: Record<string, string> = {
  bramble: "brambl",
  bridge: "bridg",
  dovecote: "dovecot",
  evening: "even",
  gosling: "gosl",
  house: "hous",
  icehouse: "icehous",
  juniper: "junip",
  meeting: "meet",
  milestone: "mileston",
  minute: "minut",
  morning: "morn",
  nettle: "nettl",
  notice: "notic",
  quarry: "quarri",
  rookery: "rookeri",
  table: "tabl",
  village: "villag",
};

const OTHER_WORDS: Record<string, [string, string]> = {
  the: ["the", "DET"],
  dear: ["dear", "ADJ"],
  repair: ["repair", "VERB"],
  survey: ["survey", "VERB"],
  record: ["record", "VERB"],
  notice: ["notice", "VERB"],
};

/** The lemma and part of speech of every type: a noun, unless it is listed above or is a numeral. */
export const ANNOTATION: Record<string, [string, string]> = Object.fromEntries(
  [...new Set(knownTexts.flatMap(({ words }) => words))].map((word) =>
    [word, OTHER_WORDS[word] ?? [word, /^\d/.test(word) ? "NUM" : "NOUN"]]),
);

export const STOPWORDS = ["dear", "the"];
