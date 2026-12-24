import type { FrequencyTokenClass } from "./FrequencyTokenClass.js";

export type FrequencyRowSelector = { "unit": "type", token: string, tokenClass: FrequencyTokenClass, caseFold: boolean, } | { "unit": "stem", token: string, tokenClass: FrequencyTokenClass, language: string | null, } | { "unit": "lemma", lemma: string, upos: string, } | { "unit": "partOfSpeech", upos: string, };
