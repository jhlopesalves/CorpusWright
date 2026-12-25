//! Builds the shared analysis corpus and exposes bounded descriptive query APIs.
//!
//! Overview, Frequency, Concordance, Collocates, comparison, and annotation projection all use
//! the same ordered document and token identities. Presentation state and progress events remain
//! in the desktop layers.

mod annotation_build;
mod build;
mod collocation;
pub mod commands;
mod compare;
pub mod concordance;
mod corpus_profile;
mod dispersion_reference;
mod distribution;
mod document_groups;
mod frequency;
mod group_frequency;
mod input;
pub mod ngrams;
mod overview;
mod overview_distribution;
mod shared;
mod term_forms;
mod vocabulary;

pub(crate) use build::compare_document_records;
pub use build::{
    AnalysisBuildError, AnalysisBuildOptions, AnalysisBuildPhase, AnalysisBuildProgress,
    AnalysisCorpus, AnalysisDocumentSelection, AnalysisDocumentSummary, build_analysis_corpus,
};

pub use annotation_build::{
    AnnotatedTermCount, AnnotationAttachError, AnnotationCacheAvailability,
    AnnotationCacheBuildError, AnnotationCacheBuildPhase, AnnotationCacheBuildProgress,
    AnnotationCacheBuildReport, AnnotationCacheState, AnnotationLayer, AnnotationLayerBuildError,
    AnnotationLayerBuildOptions, AnnotationLayerDocument, annotation_cache_availability_for_corpus,
    build_and_write_annotation_cache,
    build_and_write_annotation_cache_with_reusable_surface_corpus, build_annotation_layer,
};
pub(crate) use annotation_build::{
    AnnotationBuildTimingCounters, attach_packaged_layer, packaged_annotation_manifest,
};

pub use input::{
    AnalysisInputProvenance, AnalysisInputResolution, AnalysisInputSource, AnalysisInputStatus,
    cleaning_config_signature, resolve_analysis_input,
};

pub use collocation::{
    CONCORDANCE_MAX_COMBINED_BYTES_ENV, ConcordanceAnalysisMemoryEstimate,
    ConcordanceAnalysisMemoryLimits, ConcordanceCollocatePositionCounts, ConcordanceCollocateRow,
    ConcordanceCollocationAggregate, ConcordanceCollocationAggregationSignature,
    ConcordanceCollocationDirection, ConcordanceCollocationMeasure, ConcordanceCollocationQuery,
    ConcordanceCollocationResult, ConcordanceCollocationSortKey,
    RoutedConcordanceCollocationAggregate, aggregate_concordance_collocations_documents,
    aggregate_concordance_collocations_index, aggregate_concordance_collocations_routed_provider,
    aggregate_concordance_collocations_scan_provider,
    concordance_collocation_aggregation_signature, query_concordance_collocations_documents,
    query_concordance_collocations_from_aggregate,
};
pub use compare::{
    CompareDocumentCell, CompareDocumentRow, CompareError, CompareExpressionSummary,
    CompareExpressionsQuery, CompareExpressionsResult, compare_expressions,
};
pub(crate) use concordance::concordance_key;
pub use concordance::{
    ConcordanceBackend, ConcordanceBackendUsed, ConcordanceContextFilterDirection,
    ConcordanceDistributionItem, ConcordanceDistributionPage, ConcordanceDocument,
    ConcordanceError, ConcordanceExecutionStats, ConcordanceExpansionQuery,
    ConcordanceExpansionResult, ConcordanceFallbackReason, ConcordanceGroupProfile,
    ConcordanceIndex, ConcordanceNeighbour, ConcordancePhase, ConcordanceProfile,
    ConcordanceProfileQuery, ConcordanceProgress, ConcordanceQuery, ConcordanceResult,
    ConcordanceRow, ConcordanceSearchContext, ConcordanceSortKey, RoutedConcordanceResult,
    expand_concordance_context, query_concordance_profile, search_concordance_documents,
    search_concordance_documents_routed, search_concordance_documents_routed_provider,
    search_concordance_documents_routed_scan_provider, search_concordance_index,
};

pub use corpus_profile::{
    CorpusProfile, CoverageCurvePoint, DispersionBand, DispersionPercentiles, ProfileType,
    ProfileTypeList, query_corpus_profile,
};

pub use dispersion_reference::DispersionReference;

pub use distribution::{
    AnalysisDocumentPage, AnalysisDocumentPageItem, AnnotatedTermDistributionQuery,
    AnnotatedTermSelector, TermDistributionItem, TermDistributionPage, TermDistributionQuery,
    query_analysis_documents, query_annotated_term_distribution, query_term_distribution,
};

pub use document_groups::{DocumentGroup, query_document_groups};

pub use frequency::{
    AnnotatedFrequencyMode, AnnotatedFrequencyQuery, AnnotatedFrequencyResult, FrequencyGroupMode,
    FrequencyMatchMode, FrequencyNotice, FrequencyNoticeKind, FrequencyPage, FrequencyQuery,
    FrequencySortKey, FrequencyTermItem, FrequencyTokenClass, LexFrequencyRow, PosFrequencyRow,
    SortDirection, query_annotated_frequency, query_frequency_list,
};

pub use group_frequency::{
    AnnotatedGroupFrequencyQuery, AnnotatedGroupFrequencyResult, GroupFrequencyQuery,
    GroupFrequencyResult, GroupFrequencyRow, query_annotated_group_frequencies,
    query_group_frequencies,
};
pub use ngrams::{
    DEFAULT_MAX_SEQUENCE_CACHE_BYTES, LemmaFamilyIndex, MAX_NGRAMS_GAP_WORDS, MAX_NGRAMS_QUERIES,
    NgramsBaseQuery, NgramsBreakdownRow, NgramsContrastNeighbour, NgramsCorpusSlice,
    NgramsDocumentMeta, NgramsFieldSegment, NgramsFormRow, NgramsFormsQuery, NgramsFormsResult,
    NgramsLemmaMap, NgramsLineFilter, NgramsLineItem, NgramsLineSort, NgramsLinesQuery,
    NgramsLinesResult, NgramsNeighbourKind, NgramsNeighboursQuery, NgramsNeighboursResult,
    NgramsPairAssociation, NgramsParsedField, NgramsPlacesQuery, NgramsPlacesResult,
    NgramsQueryForms, NgramsQuerySummary, NgramsRatePoint, NgramsRatioToFirst, NgramsSegmentRole,
    NgramsSequenceCache, NgramsSequenceQuery, NgramsSequenceResult, NgramsSequenceRow,
    NgramsSequenceSort, NgramsShareInterval, NgramsSingleNeighbour, NgramsStripPart,
    NgramsSummaryResult, NgramsTextProvider, NgramsTimeBin, NgramsTimeQuery, NgramsTimeResult,
    ParsedNgramsInput, ParsedNgramsQuery, VecDocumentTextProvider, parse_ngrams_input,
    query_ngrams_forms, query_ngrams_lines, query_ngrams_neighbours, query_ngrams_places,
    query_ngrams_summary, query_ngrams_time,
};

pub use overview::{
    CorpusOverview, CorpusOverviewBalance, CorpusOverviewBuild, CorpusOverviewContext,
    CorpusOverviewDispersion, CorpusOverviewDispersionPlane, CorpusOverviewDocument,
    CorpusOverviewExtractionQuality, CorpusOverviewFinding, CorpusOverviewFindingKind,
    CorpusOverviewFindingSeverity, CorpusOverviewFrequencyConcentration,
    CorpusOverviewLexicalSpectrum, CorpusOverviewMattrDistribution, CorpusOverviewPopulation,
    CorpusOverviewRankFrequency, CorpusOverviewReading, CorpusOverviewTotals,
    CorpusOverviewVocabularyGrowth, CoverageTargetCrossing, CumulativeCoveragePoint,
    DispersionProfileBucket, DispersionRosterEntry, DispersionWitness, DispersionWitnessKind,
    FrequencySpectrumPoint, LengthHistogramBin, MattrWitness, MeanVocabularyGrowthPoint,
    RankFrequencyPoint, UniversalType, VocabularyGrowthPoint,
};

pub use overview_distribution::{
    OverviewDistributionBin, OverviewDistributionEvidencePage, OverviewDistributionEvidenceQuery,
    OverviewDistributionEvidenceRow, OverviewDistributionMetric, OverviewDistributionQuery,
    OverviewDistributionResult, OverviewDistributionScale, OverviewDistributionWitness,
    OverviewEcdfPoint, OverviewHistogramRule, OverviewQqPoint, OverviewQqReference,
    query_overview_distribution, query_overview_distribution_evidence,
};
pub use shared::StopwordLanguage;

pub use term_forms::{
    FrequencyRowQuery, FrequencyRowSelector, TermForm, TermForms, TermTopDocuments,
    query_term_forms, query_term_top_documents,
};

pub use vocabulary::{VocabularyMap, query_vocabulary_map};

#[cfg(test)]
pub(crate) fn aggregate_concordance_collocations_documents_routed(
    documents: &[ConcordanceDocument],
    query: &ConcordanceCollocationQuery,
    tokenization_config: &crate::text::tokenisation::TokenizationConfig,
    context: &mut ConcordanceSearchContext,
    backend: ConcordanceBackend,
    cancellation: &crate::analysis::concordance::index::SurfaceIndexCancellationToken,
) -> Result<RoutedConcordanceCollocationAggregate, ConcordanceError> {
    match backend {
        ConcordanceBackend::Scan => aggregate_concordance_collocations_scan_provider(
            documents.len(),
            query,
            tokenization_config,
            cancellation,
            |document_index| Some(documents[document_index].clone()),
        ),
        ConcordanceBackend::Index => {
            match aggregate_concordance_collocations_routed_provider(
                documents.len(),
                query,
                tokenization_config,
                context,
                cancellation,
                |document_index| Some(documents[document_index].clone()),
                |_| {},
            ) {
                Ok(routed) => Ok(routed),
                Err(error @ ConcordanceError::Index(_))
                    if error.prevents_unbounded_scan_fallback() =>
                {
                    Err(error)
                }
                Err(ConcordanceError::Index(_) | ConcordanceError::InvalidDocumentIdentity) => {
                    let aggregate = aggregate_concordance_collocations_documents(
                        documents,
                        query,
                        tokenization_config,
                        cancellation.clone(),
                    )?;
                    Ok(RoutedConcordanceCollocationAggregate {
                        aggregate,
                        backend_used: ConcordanceBackendUsed::ScanFallback {
                            reason: ConcordanceFallbackReason::IndexError,
                        },
                        index_rebuilt: false,
                    })
                }
                Err(error) => Err(error),
            }
        }
    }
}

#[cfg(test)]
mod test_support;

#[cfg(test)]
mod type_key_tests;
