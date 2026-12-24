/** What the core returns for the eight and the twelve texts of `known-texts.ts`, recorded without change. */
import answers from "./known-answers.json" with { type: "json" };
import answersForTwelve from "./known-answers-twelve.json" with { type: "json" };
import type { AnalysisDocumentPage } from "../src/features/analyse/ipc.ts";
import type { CorpusOverview } from "../src/generated/CorpusOverview.js";
import type { CorpusProfile } from "../src/generated/CorpusProfile.js";
import type { DocumentGroup } from "../src/generated/DocumentGroup.js";
import type { OverviewDistributionEvidencePage } from "../src/generated/OverviewDistributionEvidencePage.js";
import type { OverviewDistributionEvidenceQuery } from "../src/generated/OverviewDistributionEvidenceQuery.js";
import type { OverviewDistributionResult } from "../src/generated/OverviewDistributionResult.js";
import type { VocabularyMap } from "../src/generated/VocabularyMap.js";

export interface KnownAnswers {
  overview: CorpusOverview;
  profile: CorpusProfile;
  map: VocabularyMap;
  groups: DocumentGroup[];
  documents: AnalysisDocumentPage;
  lengths: OverviewDistributionResult;
  byLength: OverviewDistributionEvidencePage;
  byMattr: OverviewDistributionEvidencePage;
}

// Token counts are numbers in the answers, where the generated types write bigint.
export const knownAnswers = answers as unknown as KnownAnswers;
/** Ten texts or more, so the curve of vocabulary growth is fitted. */
export const twelveAnswers = answersForTwelve as unknown as KnownAnswers;

/** The page of texts that a query asks for, taken from the recorded rows as the core would. */
export function evidencePage(
  { byLength, byMattr }: Pick<KnownAnswers, "byLength" | "byMattr">,
  query: OverviewDistributionEvidenceQuery,
): OverviewDistributionEvidencePage {
  const recorded = query.metric === "mattr" ? byMattr : byLength;
  const inside = recorded.items.filter(({ metricValue: value }) =>
    (query.lowerBound === null || value > query.lowerBound || (query.lowerInclusive && value === query.lowerBound))
    && (query.upperBound === null || value < query.upperBound || (query.upperInclusive && value === query.upperBound)));
  if (!query.descending) inside.reverse();
  return {
    ...recorded,
    items: inside.slice(query.offset, query.offset + query.limit),
    totalMatchingDocuments: inside.length,
    offset: query.offset,
  };
}
