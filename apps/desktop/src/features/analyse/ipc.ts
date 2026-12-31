/**
 * Authored Analyse gateway over Rust-generated IPC contracts.
 *
 * Generated types preserve serialised field ownership. This module supplies stable frontend names,
 * request defaults, and Tauri invocation functions used by the workbench controllers.
 */
import { invoke } from "../../app/system-ipc";
export { listen, type UnlistenFn } from "../../app/system-ipc";

import type { AnnotatedFrequencyMode as GeneratedAnnotatedFrequencyMode } from "../../generated/AnnotatedFrequencyMode.js";
import type { AnnotatedFrequencyQuery as GeneratedAnnotatedFrequencyQuery } from "../../generated/AnnotatedFrequencyQuery.js";
import type { AnnotatedFrequencyResult as GeneratedAnnotatedFrequencyResult } from "../../generated/AnnotatedFrequencyResult.js";
import type { AnnotatedGroupFrequencyQuery as GeneratedAnnotatedGroupFrequencyQuery } from "../../generated/AnnotatedGroupFrequencyQuery.js";
import type { AnnotatedGroupFrequencyResult as GeneratedAnnotatedGroupFrequencyResult } from "../../generated/AnnotatedGroupFrequencyResult.js";
import type { AnnotatedTermDistributionQuery as GeneratedAnnotatedTermDistributionQuery } from "../../generated/AnnotatedTermDistributionQuery.js";
import type { AnnotatedTermSelector as GeneratedAnnotatedTermSelector } from "../../generated/AnnotatedTermSelector.js";
import type { AnnotationCacheAvailability as GeneratedAnnotationCacheAvailability } from "../../generated/AnnotationCacheAvailability.js";
import type { AnnotationCacheBuildError as GeneratedAnnotationCacheBuildError } from "../../generated/AnnotationCacheBuildError.js";
import type { AnnotationCacheBuildReport as GeneratedAnnotationCacheBuildReport } from "../../generated/AnnotationCacheBuildReport.js";
import type { AnnotationCacheBuildProgress as GeneratedAnnotationCacheBuildProgress } from "../../generated/AnnotationCacheBuildProgress.js";
import type { AnnotationCacheState as GeneratedAnnotationCacheState } from "../../generated/AnnotationCacheState.js";
import type { AnalysisDocumentSelection as GeneratedAnalysisDocumentSelection } from "../../generated/AnalysisDocumentSelection.js";
import type { CleaningConfig } from "../../generated/CleaningConfig.js";
import type { KeynessPartQuery } from "../../generated/KeynessPartQuery.js";
import type { KeynessPartResult } from "../../generated/KeynessPartResult.js";
import type { KeynessPartsQuery } from "../../generated/KeynessPartsQuery.js";
import type { KeynessPartsResult } from "../../generated/KeynessPartsResult.js";
import type { KeynessQuery } from "../../generated/KeynessQuery.js";
import type { KeynessResult } from "../../generated/KeynessResult.js";
import type { KeynessChanceResult } from "../../generated/KeynessChanceResult.js";
import type { KeynessWordQuery } from "../../generated/KeynessWordQuery.js";
import type { KeynessWordResult } from "../../generated/KeynessWordResult.js";
import type { KeynessPreviewsQuery } from "../../generated/KeynessPreviewsQuery.js";
import type { KeynessPreviewsResult } from "../../generated/KeynessPreviewsResult.js";
import type {
  AnalysisInputSource as GeneratedAnalysisInputSource,
  CorpusOverview as GeneratedCorpusOverview,
  CorpusOverviewBalance as GeneratedCorpusOverviewBalance,
  CorpusOverviewBuild as GeneratedCorpusOverviewBuild,
  CorpusOverviewDispersion as GeneratedCorpusOverviewDispersion,
  CorpusOverviewDispersionPlane as GeneratedCorpusOverviewDispersionPlane,
  CorpusOverviewDocument as GeneratedCorpusOverviewDocument,
  CorpusOverviewExtractionQuality as GeneratedCorpusOverviewExtractionQuality,
  CorpusOverviewFinding as GeneratedCorpusOverviewFinding,
  CorpusOverviewFindingKind as GeneratedCorpusOverviewFindingKind,
  CorpusOverviewFindingSeverity as GeneratedCorpusOverviewFindingSeverity,
  CorpusOverviewFrequencyConcentration as GeneratedCorpusOverviewFrequencyConcentration,
  CorpusOverviewLexicalSpectrum as GeneratedCorpusOverviewLexicalSpectrum,
  CorpusOverviewMattrDistribution as GeneratedCorpusOverviewMattrDistribution,
  CorpusOverviewPopulation as GeneratedCorpusOverviewPopulation,
  CorpusOverviewRankFrequency as GeneratedCorpusOverviewRankFrequency,
  CorpusOverviewReading as GeneratedCorpusOverviewReading,
  CorpusOverviewTotals as GeneratedCorpusOverviewTotals,
  CorpusOverviewVocabularyGrowth as GeneratedCorpusOverviewVocabularyGrowth,
  CumulativeCoveragePoint as GeneratedCumulativeCoveragePoint,
  DispersionProfileBucket as GeneratedDispersionProfileBucket,
  DispersionRosterEntry as GeneratedDispersionRosterEntry,
  DispersionWitness as GeneratedDispersionWitness,
  DispersionWitnessKind as GeneratedDispersionWitnessKind,
  FrequencySpectrumPoint as GeneratedFrequencySpectrumPoint,
  LengthHistogramBin as GeneratedLengthHistogramBin,
  MattrWitness as GeneratedMattrWitness,
  RankFrequencyPoint as GeneratedRankFrequencyPoint,
  UniversalType as GeneratedUniversalType,
  VocabularyGrowthPoint as GeneratedVocabularyGrowthPoint,
} from "../../generated/CorpusOverview.js";
import type { CorpusProfile as GeneratedCorpusProfile } from "../../generated/CorpusProfile.js";
import type { CoverageTargetCrossing as GeneratedCoverageTargetCrossing } from "../../generated/CoverageTargetCrossing.js";
import type { ConcordanceContextFilterDirection as GeneratedConcordanceContextFilterDirection } from "../../generated/ConcordanceContextFilterDirection.js";
import type { ConcordanceQuery as GeneratedConcordanceQuery } from "../../generated/ConcordanceQuery.js";
import type { ConcordanceExpansionQuery as GeneratedConcordanceExpansionQuery } from "../../generated/ConcordanceExpansionQuery.js";
import type { ConcordanceExpansionResult as GeneratedConcordanceExpansionResult } from "../../generated/ConcordanceExpansionResult.js";
import type { ConcordanceProfile as GeneratedConcordanceProfile } from "../../generated/ConcordanceProfile.js";
import type { ConcordanceProfileQuery as GeneratedConcordanceProfileQuery } from "../../generated/ConcordanceProfileQuery.js";
import type { ConcordanceGroupProfile as GeneratedConcordanceGroupProfile } from "../../generated/ConcordanceGroupProfile.js";
import type { ConcordanceNeighbour as GeneratedConcordanceNeighbour } from "../../generated/ConcordanceNeighbour.js";
import type { ConcordancePhase as GeneratedConcordancePhase } from "../../generated/ConcordancePhase.js";
import type { ConcordanceProgress as GeneratedConcordanceProgress } from "../../generated/ConcordanceProgress.js";
import type { ConcordanceCollocateRow as GeneratedConcordanceCollocateRow } from "../../generated/ConcordanceCollocateRow.js";
import type { ConcordanceCollocatePositionCounts as GeneratedConcordanceCollocatePositionCounts } from "../../generated/ConcordanceCollocatePositionCounts.js";
import type { ConcordanceCollocationDirection as GeneratedConcordanceCollocationDirection } from "../../generated/ConcordanceCollocationDirection.js";
import type { ConcordanceCollocationMeasure as GeneratedConcordanceCollocationMeasure } from "../../generated/ConcordanceCollocationMeasure.js";
import type { ConcordanceCollocationQuery as GeneratedConcordanceCollocationQuery } from "../../generated/ConcordanceCollocationQuery.js";
import type { ConcordanceCollocationResult as GeneratedConcordanceCollocationResult } from "../../generated/ConcordanceCollocationResult.js";
import type { ConcordanceCollocationSortKey as GeneratedConcordanceCollocationSortKey } from "../../generated/ConcordanceCollocationSortKey.js";
import type { ConcordanceResult as GeneratedConcordanceResult } from "../../generated/ConcordanceResult.js";
import type { ConcordanceRow as GeneratedConcordanceRow } from "../../generated/ConcordanceRow.js";
import type { ConcordanceSortKey as GeneratedConcordanceSortKey } from "../../generated/ConcordanceSortKey.js";
import type { DocumentGroup as GeneratedDocumentGroup } from "../../generated/DocumentGroup.js";
import type { FrequencyGroupMode as GeneratedFrequencyGroupMode } from "../../generated/FrequencyGroupMode.js";
import type { FrequencyMatchMode as GeneratedFrequencyMatchMode } from "../../generated/FrequencyMatchMode.js";
import type { FrequencyPage as GeneratedFrequencyPage } from "../../generated/FrequencyPage.js";
import type { FrequencyRowQuery as GeneratedFrequencyRowQuery } from "../../generated/FrequencyRowQuery.js";
import type { FrequencyRowSelector as GeneratedFrequencyRowSelector } from "../../generated/FrequencyRowSelector.js";
import type { FrequencyQuery as GeneratedFrequencyQuery } from "../../generated/FrequencyQuery.js";
import type { FrequencySortKey as GeneratedFrequencySortKey } from "../../generated/FrequencySortKey.js";
import type { FrequencyTermItem as GeneratedFrequencyTermItem } from "../../generated/FrequencyTermItem.js";
import type { FrequencyTokenClass as GeneratedFrequencyTokenClass } from "../../generated/FrequencyTokenClass.js";
import type { NgramsBaseQuery as GeneratedNgramsBaseQuery } from "../../generated/NgramsBaseQuery.js";
import type { NgramsBreakdownRow as GeneratedNgramsBreakdownRow } from "../../generated/NgramsBreakdownRow.js";
import type { NgramsContrastNeighbour as GeneratedNgramsContrastNeighbour } from "../../generated/NgramsContrastNeighbour.js";
import type { NgramsFieldSegment as GeneratedNgramsFieldSegment } from "../../generated/NgramsFieldSegment.js";
import type { NgramsFormRow as GeneratedNgramsFormRow } from "../../generated/NgramsFormRow.js";
import type { NgramsFormsQuery as GeneratedNgramsFormsQuery } from "../../generated/NgramsFormsQuery.js";
import type { NgramsFormsResult as GeneratedNgramsFormsResult } from "../../generated/NgramsFormsResult.js";
import type { NgramsLineFilter as GeneratedNgramsLineFilter } from "../../generated/NgramsLineFilter.js";
import type { NgramsLineItem as GeneratedNgramsLineItem } from "../../generated/NgramsLineItem.js";
import type { NgramsLineSort as GeneratedNgramsLineSort } from "../../generated/NgramsLineSort.js";
import type { NgramsLinesQuery as GeneratedNgramsLinesQuery } from "../../generated/NgramsLinesQuery.js";
import type { NgramsLinesResult as GeneratedNgramsLinesResult } from "../../generated/NgramsLinesResult.js";
import type { NgramsNeighbourKind as GeneratedNgramsNeighbourKind } from "../../generated/NgramsNeighbourKind.js";
import type { NgramsNeighboursQuery as GeneratedNgramsNeighboursQuery } from "../../generated/NgramsNeighboursQuery.js";
import type { NgramsNeighboursResult as GeneratedNgramsNeighboursResult } from "../../generated/NgramsNeighboursResult.js";
import type { NgramsPairAssociation as GeneratedNgramsPairAssociation } from "../../generated/NgramsPairAssociation.js";
import type { NgramsParsedField as GeneratedNgramsParsedField } from "../../generated/NgramsParsedField.js";
import type { NgramsPlacesQuery as GeneratedNgramsPlacesQuery } from "../../generated/NgramsPlacesQuery.js";
import type { NgramsPlacesResult as GeneratedNgramsPlacesResult } from "../../generated/NgramsPlacesResult.js";
import type { NgramsQueryForms as GeneratedNgramsQueryForms } from "../../generated/NgramsQueryForms.js";
import type { NgramsQuerySummary as GeneratedNgramsQuerySummary } from "../../generated/NgramsQuerySummary.js";
import type { NgramsRatePoint as GeneratedNgramsRatePoint } from "../../generated/NgramsRatePoint.js";
import type { NgramsRatioToFirst as GeneratedNgramsRatioToFirst } from "../../generated/NgramsRatioToFirst.js";
import type { NgramsSegmentRole as GeneratedNgramsSegmentRole } from "../../generated/NgramsSegmentRole.js";
import type { NgramsSequenceQuery as GeneratedNgramsSequenceQuery } from "../../generated/NgramsSequenceQuery.js";
import type { NgramsSequenceResult as GeneratedNgramsSequenceResult } from "../../generated/NgramsSequenceResult.js";
import type { NgramsSequenceRow as GeneratedNgramsSequenceRow } from "../../generated/NgramsSequenceRow.js";
import type { NgramsSequenceSort as GeneratedNgramsSequenceSort } from "../../generated/NgramsSequenceSort.js";
import type { NgramsShareInterval as GeneratedNgramsShareInterval } from "../../generated/NgramsShareInterval.js";
import type { NgramsSingleNeighbour as GeneratedNgramsSingleNeighbour } from "../../generated/NgramsSingleNeighbour.js";
import type { NgramsStripPart as GeneratedNgramsStripPart } from "../../generated/NgramsStripPart.js";
import type { NgramsSummaryResult as GeneratedNgramsSummaryResult } from "../../generated/NgramsSummaryResult.js";
import type { NgramsTimeBin as GeneratedNgramsTimeBin } from "../../generated/NgramsTimeBin.js";
import type { NgramsTimeQuery as GeneratedNgramsTimeQuery } from "../../generated/NgramsTimeQuery.js";
import type { NgramsTimeResult as GeneratedNgramsTimeResult } from "../../generated/NgramsTimeResult.js";
import type { GroupFrequencyQuery as GeneratedGroupFrequencyQuery } from "../../generated/GroupFrequencyQuery.js";
import type { GroupFrequencyResult as GeneratedGroupFrequencyResult } from "../../generated/GroupFrequencyResult.js";
import type { SortDirection as GeneratedSortDirection } from "../../generated/SortDirection.js";
import type { OverviewDistributionEvidencePage as GeneratedOverviewDistributionEvidencePage } from "../../generated/OverviewDistributionEvidencePage.js";
import type { OverviewDistributionEvidenceQuery as GeneratedOverviewDistributionEvidenceQuery } from "../../generated/OverviewDistributionEvidenceQuery.js";
import type { OverviewDistributionMetric as GeneratedOverviewDistributionMetric } from "../../generated/OverviewDistributionMetric.js";
import type { OverviewDistributionQuery as GeneratedOverviewDistributionQuery } from "../../generated/OverviewDistributionQuery.js";
import type { OverviewDistributionResult as GeneratedOverviewDistributionResult } from "../../generated/OverviewDistributionResult.js";
import type { TermDistributionItem as GeneratedTermDistributionItem } from "../../generated/TermDistributionItem.js";
import type { TermDistributionPage as GeneratedTermDistributionPage } from "../../generated/TermDistributionPage.js";
import type { TermForms as GeneratedTermForms } from "../../generated/TermForms.js";
import type { TermTopDocuments as GeneratedTermTopDocuments } from "../../generated/TermTopDocuments.js";
import type { VocabularyMap as GeneratedVocabularyMap } from "../../generated/VocabularyMap.js";

export type AnalysisInputSource = GeneratedAnalysisInputSource;
export type AnalysisBuildPhase =
  | "loadingSources"
  | "readingFiles"
  | "tokenising"
  | "computingDispersion"
  | "finalisingSummaries";
export type AnalysisBuildStateKind = "notBuilt" | "building" | "ready" | "stale" | "failed" | "cancelled";
export type FrequencySortKey = GeneratedFrequencySortKey;
export type FrequencyMatchMode = GeneratedFrequencyMatchMode;
export type FrequencyTokenClass = GeneratedFrequencyTokenClass;
export type NgramsBaseQuery = GeneratedNgramsBaseQuery;
export type NgramsBreakdownRow = GeneratedNgramsBreakdownRow;
export type NgramsContrastNeighbour = GeneratedNgramsContrastNeighbour;
export type NgramsFieldSegment = GeneratedNgramsFieldSegment;
export type NgramsFormRow = GeneratedNgramsFormRow;
export type NgramsFormsQuery = GeneratedNgramsFormsQuery;
export type NgramsFormsResult = GeneratedNgramsFormsResult;
export type NgramsLineFilter = GeneratedNgramsLineFilter;
export type NgramsLineItem = GeneratedNgramsLineItem;
export type NgramsLineSort = GeneratedNgramsLineSort;
export type NgramsLinesQuery = GeneratedNgramsLinesQuery;
export type NgramsLinesResult = GeneratedNgramsLinesResult;
export type NgramsNeighbourKind = GeneratedNgramsNeighbourKind;
export type NgramsNeighboursQuery = GeneratedNgramsNeighboursQuery;
export type NgramsNeighboursResult = GeneratedNgramsNeighboursResult;
export type NgramsPairAssociation = GeneratedNgramsPairAssociation;
export type NgramsParsedField = GeneratedNgramsParsedField;
export type NgramsPlacesQuery = GeneratedNgramsPlacesQuery;
export type NgramsPlacesResult = GeneratedNgramsPlacesResult;
export type NgramsQueryForms = GeneratedNgramsQueryForms;
export type NgramsQuerySummary = GeneratedNgramsQuerySummary;
export type NgramsRatePoint = GeneratedNgramsRatePoint;
export type NgramsRatioToFirst = GeneratedNgramsRatioToFirst;
export type NgramsSegmentRole = GeneratedNgramsSegmentRole;
export type NgramsSequenceQuery = GeneratedNgramsSequenceQuery;
export type NgramsSequenceResult = GeneratedNgramsSequenceResult;
export type NgramsSequenceRow = GeneratedNgramsSequenceRow;
export type NgramsSequenceSort = GeneratedNgramsSequenceSort;
export type NgramsShareInterval = GeneratedNgramsShareInterval;
export type NgramsSingleNeighbour = GeneratedNgramsSingleNeighbour;
export type NgramsStripPart = GeneratedNgramsStripPart;
export type NgramsSummaryResult = GeneratedNgramsSummaryResult;
export type NgramsTimeBin = GeneratedNgramsTimeBin;
export type NgramsTimeQuery = GeneratedNgramsTimeQuery;
export type NgramsTimeResult = GeneratedNgramsTimeResult;
export type FrequencyGroupMode = GeneratedFrequencyGroupMode;
export type SortDirection = GeneratedSortDirection;
export type AnnotatedFrequencyMode = GeneratedAnnotatedFrequencyMode;
export type AnnotatedFrequencyQuery = GeneratedAnnotatedFrequencyQuery;
export type AnnotatedFrequencyResult = GeneratedAnnotatedFrequencyResult;
export type AnnotatedGroupFrequencyQuery = GeneratedAnnotatedGroupFrequencyQuery;
export type AnnotatedGroupFrequencyResult = GeneratedAnnotatedGroupFrequencyResult;
export type AnnotatedTermSelector = GeneratedAnnotatedTermSelector;
export type AnnotatedTermDistributionQuery = GeneratedAnnotatedTermDistributionQuery;
export type AnnotationCacheAvailability = GeneratedAnnotationCacheAvailability;
export type AnnotationCacheBuildError = GeneratedAnnotationCacheBuildError;
export type AnnotationCacheBuildReport = GeneratedAnnotationCacheBuildReport;
export type AnnotationCacheBuildProgress = GeneratedAnnotationCacheBuildProgress;
export type AnnotationCacheState = GeneratedAnnotationCacheState;
export type TermDistributionItem = GeneratedTermDistributionItem;
export type TermDistributionPage = GeneratedTermDistributionPage;
export type TermForms = GeneratedTermForms;
export type TermTopDocuments = GeneratedTermTopDocuments;
export type CoverageTargetCrossing = GeneratedCoverageTargetCrossing;
export type OverviewDistributionMetric = GeneratedOverviewDistributionMetric;
export type OverviewDistributionQuery = GeneratedOverviewDistributionQuery;
export type OverviewDistributionResult = GeneratedOverviewDistributionResult;
export type OverviewDistributionEvidenceQuery = GeneratedOverviewDistributionEvidenceQuery;
export type OverviewDistributionEvidencePage = GeneratedOverviewDistributionEvidencePage;

export interface AnalysisDocumentSummary {
  id: number;
  sourcePath: string;
  relativePath: string;
  tokenCount: number;
}

export type CorpusOverviewFindingKind = GeneratedCorpusOverviewFindingKind;
export type CorpusOverviewFindingSeverity = GeneratedCorpusOverviewFindingSeverity;
export type CorpusOverviewTotals = GeneratedCorpusOverviewTotals;
export type CorpusOverviewPopulation = GeneratedCorpusOverviewPopulation;
export type CorpusOverviewDocument = GeneratedCorpusOverviewDocument;
export type CorpusOverviewBalance = GeneratedCorpusOverviewBalance;
export type LengthHistogramBin = GeneratedLengthHistogramBin;
export type CorpusOverviewExtractionQuality = GeneratedCorpusOverviewExtractionQuality;
export type CorpusOverviewLexicalSpectrum = GeneratedCorpusOverviewLexicalSpectrum;
export type MattrWitness = GeneratedMattrWitness;
export type CorpusOverviewMattrDistribution = GeneratedCorpusOverviewMattrDistribution;
export type CorpusOverviewFrequencyConcentration = GeneratedCorpusOverviewFrequencyConcentration;
export type CumulativeCoveragePoint = GeneratedCumulativeCoveragePoint;
export type FrequencySpectrumPoint = GeneratedFrequencySpectrumPoint;
export type RankFrequencyPoint = GeneratedRankFrequencyPoint;
export type CorpusOverviewRankFrequency = GeneratedCorpusOverviewRankFrequency;
export type VocabularyGrowthPoint = GeneratedVocabularyGrowthPoint;
export type CorpusOverviewVocabularyGrowth = GeneratedCorpusOverviewVocabularyGrowth;
export type CorpusOverviewDispersion = GeneratedCorpusOverviewDispersion;
export type DispersionProfileBucket = GeneratedDispersionProfileBucket;
export type DispersionWitnessKind = GeneratedDispersionWitnessKind;
export type DispersionWitness = GeneratedDispersionWitness;
export type CorpusOverviewDispersionPlane = GeneratedCorpusOverviewDispersionPlane;
export type DispersionRosterEntry = GeneratedDispersionRosterEntry;
export type UniversalType = GeneratedUniversalType;
export type CorpusOverviewFinding = GeneratedCorpusOverviewFinding;
export type CorpusOverviewReading = GeneratedCorpusOverviewReading;
export type CorpusOverviewBuild = GeneratedCorpusOverviewBuild;
export type CorpusOverview = GeneratedCorpusOverview;
export type CorpusProfile = GeneratedCorpusProfile;
export type VocabularyMap = GeneratedVocabularyMap;
export type DocumentGroup = GeneratedDocumentGroup;
export type GroupFrequencyQuery = GeneratedGroupFrequencyQuery;
export type GroupFrequencyResult = GeneratedGroupFrequencyResult;

export interface AnalysisBuildProgress {
  filesDone: number;
  filesTotal: number;
  tokensSeen: number;
  typesSeen: number;
  currentPhase: AnalysisBuildPhase;
  elapsedMs: number;
}

export interface AnalysisBuildStatus {
  state: AnalysisBuildStateKind;
  progress: AnalysisBuildProgress | null;
  error: string | null;
  overview: CorpusOverview | null;
}

export type AnalysisDocumentSelection = GeneratedAnalysisDocumentSelection;
export type FrequencyQuery = GeneratedFrequencyQuery;
export type FrequencyTermItem = GeneratedFrequencyTermItem;
export type FrequencyPage = GeneratedFrequencyPage;
export type FrequencyRowQuery = GeneratedFrequencyRowQuery;
export type FrequencyRowSelector = GeneratedFrequencyRowSelector;
export type ConcordanceContextFilterDirection = GeneratedConcordanceContextFilterDirection;
export type ConcordanceQuery = GeneratedConcordanceQuery;
export type ConcordanceExpansionQuery = GeneratedConcordanceExpansionQuery;
export type ConcordanceExpansionResult = GeneratedConcordanceExpansionResult;
export type ConcordanceProfile = GeneratedConcordanceProfile;
export type ConcordanceProfileQuery = GeneratedConcordanceProfileQuery;
export type ConcordanceGroupProfile = GeneratedConcordanceGroupProfile;
export type ConcordanceNeighbour = GeneratedConcordanceNeighbour;
export type ConcordancePhase = GeneratedConcordancePhase;
export type ConcordanceProgress = GeneratedConcordanceProgress;
export type ConcordanceCollocateRow = GeneratedConcordanceCollocateRow;
export type ConcordanceCollocatePositionCounts = GeneratedConcordanceCollocatePositionCounts;
export type ConcordanceCollocationDirection = GeneratedConcordanceCollocationDirection;
export type ConcordanceCollocationMeasure = GeneratedConcordanceCollocationMeasure;
export type ConcordanceCollocationQuery = GeneratedConcordanceCollocationQuery;
export type ConcordanceCollocationResult = GeneratedConcordanceCollocationResult;
export type ConcordanceCollocationSortKey = GeneratedConcordanceCollocationSortKey;
export type ConcordanceRow = GeneratedConcordanceRow;
export type ConcordanceResult = GeneratedConcordanceResult;
export type ConcordanceSortKey = GeneratedConcordanceSortKey;

export interface AnalysisDocumentPageItem extends AnalysisDocumentSummary {
  typeCount?: number;
  selected: boolean;
}

export interface AnalysisDocumentPage {
  totalCount: number;
  offset: number;
  limit: number;
  items: AnalysisDocumentPageItem[];
  selectedCount: number;
  totalDocumentCount: number;
}

export function defaultAnalysisDocumentSelection(): AnalysisDocumentSelection {
  return { allDocuments: true, ids: [], excludedIds: [] };
}

export function buildAnalysisCorpus(
  indices: number[] | null,
  corpusVersion: number,
  buildSignature: string,
  cleaningConfig: CleaningConfig,
): Promise<CorpusOverview> {
  return invoke<CorpusOverview>("build_analysis_corpus_command", {
    request: {
      indices,
      corpusVersion,
      buildSignature,
      cleaningConfig,
    },
  });
}

export function cancelAnalysisBuild(): Promise<void> {
  return invoke("cancel_analysis_build_command");
}

export function buildAnnotationCache(
  indices: number[] | null,
  corpusVersion: number,
  buildSignature: string,
  cleaningConfig: CleaningConfig,
): Promise<AnnotationCacheBuildReport> {
  return invoke<AnnotationCacheBuildReport>("build_annotation_cache_command", {
    request: {
      indices,
      corpusVersion,
      buildSignature,
      cleaningConfig,
    },
  });
}

export function cancelAnnotationBuild(): Promise<void> {
  return invoke("cancel_annotation_cache_build_command");
}

export function getAnalysisBuildStatus(cleaningConfig: CleaningConfig): Promise<AnalysisBuildStatus> {
  return invoke<AnalysisBuildStatus>("get_analysis_build_status_command", { cleaningConfig });
}

export function computeCorpusOverview(cleaningConfig: CleaningConfig): Promise<CorpusOverview> {
  return invoke<CorpusOverview>("compute_corpus_overview_command", { cleaningConfig });
}

export function queryCorpusProfile(cleaningConfig: CleaningConfig): Promise<CorpusProfile> {
  return invoke<CorpusProfile>("query_corpus_profile_command", { cleaningConfig });
}

export function queryVocabularyMap(
  minimumFrequency: number,
  cleaningConfig: CleaningConfig,
): Promise<VocabularyMap> {
  return invoke<VocabularyMap>("query_vocabulary_map_command", { minimumFrequency, cleaningConfig });
}

export type { KeynessQuery, KeynessResult, KeynessChanceResult, KeynessWordQuery, KeynessWordResult };
export type { KeynessPartQuery, KeynessPartResult, KeynessPartsQuery, KeynessPartsResult };

export function queryKeynessParts(query: KeynessPartsQuery, cleaningConfig: CleaningConfig): Promise<KeynessPartsResult> {
  return invoke("query_keyness_parts_command", { query, cleaningConfig });
}

export function queryKeynessPart(query: KeynessPartQuery, cleaningConfig: CleaningConfig): Promise<KeynessPartResult> {
  return invoke("query_keyness_part_command", { query, cleaningConfig });
}

export function cancelKeyness(): Promise<void> {
  return invoke("cancel_keyness_command");
}

export function queryKeyness(query: KeynessQuery, cleaningConfig: CleaningConfig): Promise<KeynessResult> {
  return invoke("query_keyness_command", { query, cleaningConfig });
}

export function queryKeynessChance(query: KeynessQuery, cleaningConfig: CleaningConfig): Promise<KeynessChanceResult> {
  return invoke("query_keyness_chance_command", { query, cleaningConfig });
}

export function queryKeynessWord(query: KeynessWordQuery, cleaningConfig: CleaningConfig): Promise<KeynessWordResult> {
  return invoke("query_keyness_word_command", { query, cleaningConfig });
}

export function queryKeynessPreviews(query: KeynessPreviewsQuery, cleaningConfig: CleaningConfig): Promise<KeynessPreviewsResult> {
  return invoke("query_keyness_previews_command", { query, cleaningConfig });
}

export function queryDocumentGroups(cleaningConfig: CleaningConfig): Promise<DocumentGroup[]> {
  return invoke<DocumentGroup[]>("query_document_groups_command", { cleaningConfig });
}

export function queryGroupFrequencies(
  query: GroupFrequencyQuery,
  cleaningConfig: CleaningConfig,
  exportRows = false,
): Promise<GroupFrequencyResult> {
  return invoke<GroupFrequencyResult>("query_group_frequencies_command", { query, cleaningConfig, ...(exportRows?{exportRows}: {}) });
}

export function queryAnnotatedGroupFrequencies(
  query: AnnotatedGroupFrequencyQuery,
  cleaningConfig: CleaningConfig,
  exportRows = false,
): Promise<AnnotatedGroupFrequencyResult> {
  return invoke<AnnotatedGroupFrequencyResult>("query_annotated_group_frequencies_command", {
    query,
    cleaningConfig,
    ...(exportRows?{exportRows}: {}),
  });
}

export function queryTermForms(
  query: FrequencyRowQuery,
  cleaningConfig: CleaningConfig,
): Promise<TermForms> {
  return invoke<TermForms>("query_term_forms_command", { query, cleaningConfig });
}

export function queryTermTopDocuments(
  query: FrequencyRowQuery,
  cleaningConfig: CleaningConfig,
): Promise<TermTopDocuments> {
  return invoke<TermTopDocuments>("query_term_top_documents_command", { query, cleaningConfig });
}

export function queryOverviewDistribution(
  query: OverviewDistributionQuery,
  cleaningConfig: CleaningConfig,
): Promise<OverviewDistributionResult> {
  return invoke<OverviewDistributionResult>("query_overview_distribution_command", {
    query,
    cleaningConfig,
  });
}

export function queryOverviewDistributionEvidence(
  query: OverviewDistributionEvidenceQuery,
  cleaningConfig: CleaningConfig,
): Promise<OverviewDistributionEvidencePage> {
  return invoke<OverviewDistributionEvidencePage>(
    "query_overview_distribution_evidence_command",
    { query, cleaningConfig },
  );
}

export function queryFrequencyList(
  query: FrequencyQuery,
  cleaningConfig: CleaningConfig,
  exportRows = false,
): Promise<FrequencyPage> {
  return invoke<FrequencyPage>("query_frequency_list_command", { query, cleaningConfig, ...(exportRows?{exportRows}: {}) });
}

export function queryAnnotatedFrequency(
  query: AnnotatedFrequencyQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
  exportRows = false,
): Promise<AnnotatedFrequencyResult> {
  return invoke<AnnotatedFrequencyResult>("query_annotated_frequency_command", {
    query,
    corpusVersion,
    cleaningConfig,
    ...(exportRows?{exportRows}: {}),
  });
}

export function searchConcordance(
  query: ConcordanceQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<ConcordanceResult> {
  return invoke<ConcordanceResult>("search_concordance_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function queryConcordanceProfile(
  query: ConcordanceProfileQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<ConcordanceProfile> {
  return invoke<ConcordanceProfile>("query_concordance_profile_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function expandConcordanceContext(
  query: ConcordanceExpansionQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<ConcordanceExpansionResult> {
  return invoke<ConcordanceExpansionResult>("expand_concordance_context_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function cancelConcordance(): Promise<void> {
  return invoke("cancel_concordance_command");
}

export function parseNgramsInput(input: string): Promise<NgramsParsedField> {
  return invoke<NgramsParsedField>("parse_ngrams_input_command", { input });
}

export function cancelNgrams(): Promise<void> {
  return invoke("cancel_ngrams_command");
}

export function queryNgramsSummary(
  query: NgramsBaseQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<NgramsSummaryResult> {
  return invoke<NgramsSummaryResult>("query_ngrams_summary_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function queryNgramsPlaces(
  query: NgramsPlacesQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<NgramsPlacesResult> {
  return invoke<NgramsPlacesResult>("query_ngrams_places_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function queryNgramsNeighbours(
  query: NgramsNeighboursQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<NgramsNeighboursResult> {
  return invoke<NgramsNeighboursResult>("query_ngrams_neighbours_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function queryNgramsForms(
  query: NgramsFormsQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<NgramsFormsResult> {
  return invoke<NgramsFormsResult>("query_ngrams_forms_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function queryNgramsLines(
  query: NgramsLinesQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<NgramsLinesResult> {
  return invoke<NgramsLinesResult>("query_ngrams_lines_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function queryNgramsTime(
  query: NgramsTimeQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<NgramsTimeResult> {
  return invoke<NgramsTimeResult>("query_ngrams_time_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function queryNgramsSequences(
  query: NgramsSequenceQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<NgramsSequenceResult> {
  return invoke<NgramsSequenceResult>("query_ngrams_sequences_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function queryConcordanceCollocations(
  query: ConcordanceCollocationQuery,
  corpusVersion: number,
  cleaningConfig: CleaningConfig,
): Promise<ConcordanceCollocationResult> {
  return invoke<ConcordanceCollocationResult>("query_concordance_collocations_command", {
    query,
    corpusVersion,
    cleaningConfig,
  });
}

export function queryAnalysisDocuments(
  selection: AnalysisDocumentSelection,
  query: string,
  offset: number,
  limit: number,
  cleaningConfig: CleaningConfig,
): Promise<AnalysisDocumentPage> {
  return invoke<AnalysisDocumentPage>("query_analysis_documents_command", {
    selection,
    query,
    offset,
    limit,
    cleaningConfig,
  });
}

export function queryTermDistribution(
  token: string,
  selection: AnalysisDocumentSelection,
  groupBy: FrequencyGroupMode,
  caseFold: boolean,
  language: string | null,
  tokenClass: FrequencyTokenClass,
  posFilter: string | null,
  offset: number,
  limit: number,
  cleaningConfig: CleaningConfig,
): Promise<TermDistributionPage> {
  return invoke<TermDistributionPage>("query_term_distribution_command", {
    token,
    selection,
    groupBy,
    caseFold,
    language,
    tokenClass,
    posFilter,
    offset,
    limit,
    cleaningConfig,
  });
}

export function queryAnnotatedTermDistribution(
  query: AnnotatedTermDistributionQuery,
  cleaningConfig: CleaningConfig,
): Promise<TermDistributionPage> {
  return invoke<TermDistributionPage>("query_annotated_term_distribution_command", {
    query,
    cleaningConfig,
  });
}
