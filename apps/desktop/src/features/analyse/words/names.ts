/** The names of the units, the parts of speech and the choices of the lists of Words. */
import type { ProjectLanguage } from "../../../generated/ProjectLanguage.js";
import type { FrequencyMatchMode, FrequencyTokenClass } from "../ipc";
import type { Unit } from "./lists";

export const UNITS: ReadonlyArray<readonly [Unit, string]> = [
  ["types", "Types"], ["lemmas", "Lemmas"], ["stems", "Stems"], ["partsOfSpeech", "Parts of speech"],
];

/** The heading of the first column. */
export const UNIT_HEADS: Record<Unit, string> = {
  types: "Type", lemmas: "Lemma", stems: "Stem", partsOfSpeech: "Part of speech",
};

export const MATCH_MODES: ReadonlyArray<readonly [FrequencyMatchMode, string]> = [
  ["contains", "Contains"], ["startsWith", "Starts with"], ["exact", "Exact form"], ["regex", "Regular expression"],
];

export const TYPE_CLASSES: ReadonlyArray<readonly [FrequencyTokenClass, string]> = [
  ["alphabetic", "Alphabetic"],
  ["includeSingles", "Alphabetic, with single letters"],
  ["includeNumerals", "With numerals"],
  ["all", "All types"],
];

const PART_OF_SPEECH_NAMES: Record<string, string> = {
  ADJ: "Adjective",
  ADP: "Adposition",
  ADV: "Adverb",
  AUX: "Auxiliary",
  CCONJ: "Coordinating conjunction",
  DET: "Determiner",
  INTJ: "Interjection",
  NOUN: "Noun",
  NUM: "Numeral",
  PART: "Particle",
  PRON: "Pronoun",
  PROPN: "Proper noun",
  PUNCT: "Punctuation",
  SCONJ: "Subordinating conjunction",
  SYM: "Symbol",
  VERB: "Verb",
  X: "Other",
};

export const partOfSpeech = (upos: string): string => PART_OF_SPEECH_NAMES[upos] ?? upos;

/** The parts of speech that a list of lemmas can be limited to. Punctuation has no lemmas. */
export const PARTS_OF_SPEECH: ReadonlyArray<readonly [string, string]> = [
  ["", "All"],
  ...Object.entries(PART_OF_SPEECH_NAMES).filter(([upos]) => upos !== "PUNCT"),
];

/** A rate per so many tokens, and how it is said. */
export type RateBase = "1000000" | "100000" | "10000";
/** Occurrences are always shown. A rate is only added to them when it is chosen. */
export type RateChoice = "none" | RateBase;
export const RATES: ReadonlyArray<readonly [RateChoice, string]> = [
  ["none", "none"], ["10000", "per 10,000"], ["100000", "per 100,000"], ["1000000", "per million"],
];
export const rateName = (base: RateBase): string => RATES.find(([id]) => id === base)![1];

const MODELS: Record<ProjectLanguage, string> = { en: "English EWT", fr: "French Sequoia", pt: "Portuguese Bosque" };
export const MODEL_TREEBANKS = "Universal Dependencies 2.1";

const languages = new Intl.DisplayNames(["en-GB"], { type: "language" });
export const languageName = (code: string): string => languages.of(code) ?? code;

/** The annotation model of each language, with "and" before the last. */
export const modelNames = (codes: readonly string[]): string => codes
  .map((code) => MODELS[code as ProjectLanguage] ?? languageName(code))
  .reduce((all, name, index) => all + (index === 0 ? "" : index === codes.length - 1 ? " and " : ", ") + name, "");
