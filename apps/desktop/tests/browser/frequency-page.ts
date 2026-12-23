/** The first page of the frequency list of the known texts. */
import type { FrequencyPage } from "../../src/generated/FrequencyPage.js";
import { knownAnswers } from "../known-corpus.js";

const { dispersion, totalTokens, totalTypes } = knownAnswers.overview;

export const frequencyPage: FrequencyPage = {
  totalTerms: totalTypes,
  scopedTotalTypes: totalTypes,
  offset: 0,
  limit: 100,
  items: dispersion.roster.map(({ token, frequency, documentFrequency, dp }) => ({
    token,
    frequency,
    documentFrequency,
    ratePer10k: frequency / totalTokens * 10_000,
    ratePerMillion: frequency / totalTokens * 1_000_000,
    dispersion: dp,
  })),
  selectedDocumentCount: 8,
  totalDocumentCount: 8,
  scopedTotalTokens: totalTokens,
  queryError: null,
  notices: [],
};
