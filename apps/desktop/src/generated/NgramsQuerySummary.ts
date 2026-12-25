import type { NgramsRatePoint } from "./NgramsRatePoint.js";
import type { NgramsRatioToFirst } from "./NgramsRatioToFirst.js";
import type { NgramsPairAssociation } from "./NgramsPairAssociation.js";

export type NgramsQuerySummary = { text: string, invalidReason: string | null, requiresAnnotation: boolean, noMatchingSubcorpus: boolean, usesLemma: boolean, stats: NgramsRatePoint, ratioToFirst: NgramsRatioToFirst | null, pair: NgramsPairAssociation | null, };
