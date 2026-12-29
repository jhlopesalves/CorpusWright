//! Generates TypeScript type definitions for frontend-facing IPC and domain types.
//!
//! Output is written under `apps/desktop/src/generated/`.

use std::fs;
use std::path::{Path, PathBuf};
use ts_rs::TS;

use corpuswright_core::analysis::{
    AnalysisDocumentSelection, AnalysisInputSource, AnnotatedFrequencyMode,
    AnnotatedFrequencyQuery, AnnotatedFrequencyResult, AnnotatedGroupFrequencyQuery,
    AnnotatedGroupFrequencyResult, AnnotatedTermDistributionQuery, AnnotatedTermSelector,
    AnnotationCacheAvailability, AnnotationCacheBuildError, AnnotationCacheBuildPhase,
    AnnotationCacheBuildProgress, AnnotationCacheBuildReport, AnnotationCacheState,
    ConcordanceCollocatePositionCounts, ConcordanceCollocateRow, ConcordanceCollocationDirection,
    ConcordanceCollocationMeasure, ConcordanceCollocationQuery, ConcordanceCollocationResult,
    ConcordanceCollocationSortKey, ConcordanceContextFilterDirection, ConcordanceDistributionItem,
    ConcordanceDistributionPage, ConcordanceExpansionQuery, ConcordanceExpansionResult,
    ConcordanceGroupProfile, ConcordanceNeighbour, ConcordanceProfile, ConcordanceProfileQuery,
    ConcordanceQuery, ConcordanceResult, ConcordanceRow, ConcordanceSortKey, CorpusOverview,
    CorpusOverviewBalance, CorpusOverviewBuild, CorpusOverviewDispersion,
    CorpusOverviewDispersionPlane, CorpusOverviewDocument, CorpusOverviewExtractionQuality,
    CorpusOverviewFinding, CorpusOverviewFindingKind, CorpusOverviewFindingSeverity,
    CorpusOverviewFrequencyConcentration, CorpusOverviewLexicalSpectrum,
    CorpusOverviewMattrDistribution, CorpusOverviewPopulation, CorpusOverviewRankFrequency,
    CorpusOverviewReading, CorpusOverviewTotals, CorpusOverviewVocabularyGrowth, CorpusProfile,
    CoverageCurvePoint, CoverageTargetCrossing, CumulativeCoveragePoint, DispersionBand,
    DispersionPercentiles, DispersionProfileBucket, DispersionReference, DispersionRosterEntry,
    DispersionWitness, DispersionWitnessKind, DocumentGroup, FrequencyGroupMode,
    FrequencyMatchMode, FrequencyNotice, FrequencyNoticeKind, FrequencyPage, FrequencyQuery,
    FrequencyRowQuery, FrequencyRowSelector, FrequencySortKey, FrequencySpectrumPoint,
    FrequencyTermItem, FrequencyTokenClass, GroupFrequencyQuery, GroupFrequencyResult,
    GroupFrequencyRow, KeynessBand, KeynessChanceResult, KeynessGroup, KeynessPartQuery,
    KeynessPartResult, KeynessPartWord, KeynessPartsGroup, KeynessPartsQuery, KeynessPartsResult,
    KeynessPartsRow, KeynessPreview, KeynessPreviewsQuery, KeynessPreviewsResult, KeynessQuery,
    KeynessResult, KeynessRow, KeynessShuffleResult, KeynessSide, KeynessSubcorpusCount,
    KeynessTextCount, KeynessWordQuery, KeynessWordResult, LengthHistogramBin, LexFrequencyRow,
    MattrWitness, MeanVocabularyGrowthPoint, NgramsBaseQuery, NgramsBreakdownRow,
    NgramsContrastNeighbour, NgramsFieldSegment, NgramsFormRow, NgramsFormsQuery,
    NgramsFormsResult, NgramsLineFilter, NgramsLineItem, NgramsLineSort, NgramsLinesQuery,
    NgramsLinesResult, NgramsNeighbourKind, NgramsNeighboursQuery, NgramsNeighboursResult,
    NgramsPairAssociation, NgramsParsedField, NgramsPlacesQuery, NgramsPlacesResult,
    NgramsQueryForms, NgramsQuerySummary, NgramsRatePoint, NgramsRatioToFirst, NgramsSegmentRole,
    NgramsSequenceQuery, NgramsSequenceResult, NgramsSequenceRow, NgramsSequenceSort,
    NgramsShareInterval, NgramsSingleNeighbour, NgramsStripPart, NgramsSummaryResult,
    NgramsTimeBin, NgramsTimeQuery, NgramsTimeResult, OverviewDistributionBin,
    OverviewDistributionEvidencePage, OverviewDistributionEvidenceQuery,
    OverviewDistributionEvidenceRow, OverviewDistributionMetric, OverviewDistributionQuery,
    OverviewDistributionResult, OverviewDistributionScale, OverviewDistributionWitness,
    OverviewEcdfPoint, OverviewHistogramRule, OverviewQqPoint, OverviewQqReference,
    PosFrequencyRow, ProfileType, ProfileTypeList, RankFrequencyPoint, SortDirection,
    TermDistributionItem, TermDistributionPage, TermForm, TermForms, TermTopDocuments,
    UniversalType, VocabularyGrowthPoint, VocabularyMap,
};
use corpuswright_core::annotation::UniversalPos;
use corpuswright_core::corpus::preview::{
    CombinedPreview, FilePreview, PreviewWarning, PreviewWarningKind,
};
use corpuswright_core::corpus::search::{SearchHit, SearchResult};
use corpuswright_core::corpus::{
    CorpusSummary, DocumentRecord, DocumentType, DocumentTypeCounts, ScanReport,
};
use corpuswright_core::export::manifest::{
    ExportManifest, ExportSpeakerLabels, ManifestFileRecord,
};
use corpuswright_core::export::{ExportReport, ExportWarning, ExportWarningKind};
use corpuswright_core::preparation::cleaning::{
    CleaningConfig, CleaningCount, CleaningOperation, CleaningReport, PdfEmbeddedTextStrategy,
    PdfOcrQuality, PdfTextSource, ReasonCount, RemovalMatcher, RemovalRule, RemovalRuleSource,
    RemovalScope, RemovalSummary, RemovedTextExample, ReplacementRule, SkippedRuleNotice,
    TableExtractionStrategy,
};
use corpuswright_core::preparation::exclusions::{
    ExportPreparationExclusions, PreparationExclusionReport, PreparationExclusionSet,
    SourceSpeakerLabels, StoredPreparationExclusion,
};
use corpuswright_core::preparation::inspection::{
    CleaningRuleEffect, PreparationBlock, PreparationBlockKind, PreparationExclusions,
    PreparationLineRange, PreparationRule, PreparationTextSummary,
};
use corpuswright_core::preparation::repeated_artifacts::promotion::{
    RepeatedArtifactMatcherKind, RepeatedArtifactPromotion,
};
use corpuswright_core::preparation::repeated_artifacts::{
    ArtifactRiskLabel, CandidateContentClass, CandidateTextProfile, CandidateTextSignalLabel,
    PositionSummary, RepeatedArtifactCandidate, RepeatedArtifactExample, RepeatedArtifactKind,
    RepeatedArtifactMemoryStage, RepeatedArtifactScanConfig, RepeatedArtifactScanDiagnostics,
    RepeatedArtifactScanError, RepeatedArtifactScanPhase, RepeatedArtifactScanProgress,
    RepeatedArtifactScanReport,
};
use corpuswright_core::preparation::repeated_passages::{
    PassageKind, PassagePlace, PassagePosition, PassageReason, PassageScanConfig, RepeatedLine,
    RepeatedPassage, RepeatedPassageReport,
};
use corpuswright_core::preparation::speaker_labels::{
    SpeakerLabelPlace, SpeakerLabelPlaces, TextSpeakerLabels, WrittenSpeakerLabels,
};
use corpuswright_core::project::batch::{
    FileBatchSource, FileExtractionPlan, FileExtractionSummary, FileIntakeDecision,
    FileRegistration,
};
use corpuswright_core::project::recognition::RecognisedSource;
use corpuswright_core::project::sources::{
    ProjectSource, ProjectSourceExtractionRoute, ProjectSourceImportPolicy,
    ProjectSourceImportReview, ProjectSourceKind, ProjectSourceKindCounts, ProjectSourceManifest,
    ProjectSourcePage, ProjectSourcePdfProfile, ProjectSourcePreviewItem,
    ProjectSourcePreviewViewport, ProjectSourceSelectionDescriptor, ProjectSourceSelectionViewport,
    ProjectSourceStatus, ProjectSourceStatusCounts, ProjectSourceSummary, ProjectSourceUpdate,
};
use corpuswright_core::project::{ActiveProject, CreateCorpusProjectRequest};
use corpuswright_core::sources::decode::{DecodeStrategy, SourceEncoding};
use corpuswright_core::sources::pdf::audit::{
    PdfAuditQuality, PdfAuditResult, PdfAuditSuggestedProfile,
};
use corpuswright_core::sources::pdf::recognition::{
    FileRecognition, PageDetail, PageOrigin, PageRecognition, PdfKind, PdfRecognition,
    RecognitionReason,
};
use corpuswright_core::sources::pdf::trial::{TrialBounds, TrialPage, TrialReading, TrialWord};
use corpuswright_core::sources::pdf::{
    PdfPageExtractionMethod, PdfPageRangePage, PdfPageRangeResult,
};
use corpuswright_core::text::language::{
    DetectedLanguage, DocumentLanguage, LanguageResolution, ProjectLanguage,
};
use corpuswright_core::text::speaker_labels::{
    CountedSpeakerLabel, SpeakerLabel, SpeakerLabelForm,
};
use corpuswright_core::text::tokenisation::{
    TokenizationConfig, TokenizationManifest, UnicodeNormalizationForm,
};

struct TypeImport {
    name: &'static str,
    file: &'static str,
}

fn trim_trailing_whitespace(input: &str) -> String {
    input
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n")
}

fn export_type<T: TS>(out_dir: &Path, imports: &[TypeImport], re_exports: &[&str]) {
    let mut content = String::new();
    for import in imports {
        content.push_str(&format!(
            "import type {{ {} }} from \"./{}.js\";\n",
            import.name, import.file
        ));
    }
    if !imports.is_empty() {
        content.push('\n');
    }
    if !re_exports.is_empty() {
        content.push_str(&format!("export type {{ {} }};\n\n", re_exports.join(", ")));
    }
    content.push_str(&format!(
        "export {}\n",
        trim_trailing_whitespace(T::decl().trim_end())
    ));

    let file_path = out_dir.join(format!("{}.ts", T::name()));
    fs::write(&file_path, &content)
        .unwrap_or_else(|e| panic!("failed to write {}: {}", file_path.display(), e));
    eprintln!("  wrote {}", file_path.display());
}

fn main() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let out_dir = manifest_dir
        .join("../../apps/desktop/src/generated/")
        .canonicalize()
        .expect("failed to resolve output directory");

    eprintln!("Exporting TypeScript bindings to {}", out_dir.display());

    export_type::<ReplacementRule>(&out_dir, &[], &[]);
    export_type::<RemovalRuleSource>(&out_dir, &[], &[]);
    export_type::<RemovalScope>(&out_dir, &[], &[]);
    export_type::<RemovalMatcher>(&out_dir, &[], &[]);
    export_type::<RemovalRule>(
        &out_dir,
        &[
            TypeImport {
                name: "RemovalRuleSource",
                file: "RemovalRuleSource",
            },
            TypeImport {
                name: "RemovalMatcher",
                file: "RemovalMatcher",
            },
            TypeImport {
                name: "RemovalScope",
                file: "RemovalScope",
            },
        ],
        &[],
    );
    export_type::<TableExtractionStrategy>(&out_dir, &[], &[]);
    export_type::<PdfEmbeddedTextStrategy>(&out_dir, &[], &[]);
    export_type::<PdfTextSource>(&out_dir, &[], &[]);
    export_type::<PdfOcrQuality>(&out_dir, &[], &[]);
    export_type::<PdfPageExtractionMethod>(&out_dir, &[], &[]);
    export_type::<PdfPageRangePage>(
        &out_dir,
        &[TypeImport {
            name: "PdfPageExtractionMethod",
            file: "PdfPageExtractionMethod",
        }],
        &[],
    );
    export_type::<PdfPageRangeResult>(
        &out_dir,
        &[TypeImport {
            name: "PdfPageRangePage",
            file: "PdfPageRangePage",
        }],
        &[],
    );
    export_type::<PdfKind>(&out_dir, &[], &[]);
    export_type::<PageOrigin>(&out_dir, &[], &[]);
    export_type::<RecognitionReason>(&out_dir, &[], &[]);
    export_type::<PageDetail>(&out_dir, &[], &[]);
    export_type::<PageRecognition>(
        &out_dir,
        &[
            TypeImport {
                name: "PageOrigin",
                file: "PageOrigin",
            },
            TypeImport {
                name: "PageDetail",
                file: "PageDetail",
            },
        ],
        &[],
    );
    export_type::<PdfRecognition>(
        &out_dir,
        &[
            TypeImport {
                name: "PdfKind",
                file: "PdfKind",
            },
            TypeImport {
                name: "RecognitionReason",
                file: "RecognitionReason",
            },
            TypeImport {
                name: "PageRecognition",
                file: "PageRecognition",
            },
        ],
        &[],
    );
    export_type::<FileRecognition>(
        &out_dir,
        &[
            TypeImport {
                name: "PdfRecognition",
                file: "PdfRecognition",
            },
            TypeImport {
                name: "PdfKind",
                file: "PdfKind",
            },
        ],
        &[],
    );
    export_type::<RecognisedSource>(
        &out_dir,
        &[TypeImport {
            name: "FileRecognition",
            file: "FileRecognition",
        }],
        &[],
    );
    export_type::<FileIntakeDecision>(
        &out_dir,
        &[
            TypeImport {
                name: "ProjectSourcePdfProfile",
                file: "ProjectSourcePdfProfile",
            },
            TypeImport {
                name: "StoredPreparationExclusion",
                file: "StoredPreparationExclusion",
            },
        ],
        &[],
    );
    export_type::<FileRegistration>(&out_dir, &[], &[]);
    export_type::<FileExtractionPlan>(
        &out_dir,
        &[
            TypeImport {
                name: "ProjectSource",
                file: "ProjectSource",
            },
            TypeImport {
                name: "ProjectSourcePdfProfile",
                file: "ProjectSourcePdfProfile",
            },
        ],
        &[],
    );
    export_type::<FileBatchSource>(
        &out_dir,
        &[
            TypeImport {
                name: "ProjectSource",
                file: "ProjectSource",
            },
            TypeImport {
                name: "FileRecognition",
                file: "FileRecognition",
            },
        ],
        &[],
    );
    export_type::<FileExtractionSummary>(&out_dir, &[], &[]);
    export_type::<TrialBounds>(&out_dir, &[], &[]);
    export_type::<TrialWord>(
        &out_dir,
        &[TypeImport {
            name: "TrialBounds",
            file: "TrialBounds",
        }],
        &[],
    );
    export_type::<TrialReading>(
        &out_dir,
        &[
            TypeImport {
                name: "TrialWord",
                file: "TrialWord",
            },
            TypeImport {
                name: "PdfPageExtractionMethod",
                file: "PdfPageExtractionMethod",
            },
        ],
        &[],
    );
    export_type::<TrialPage>(
        &out_dir,
        &[TypeImport {
            name: "TrialReading",
            file: "TrialReading",
        }],
        &[],
    );
    export_type::<PdfAuditQuality>(&out_dir, &[], &[]);
    export_type::<PdfAuditSuggestedProfile>(&out_dir, &[], &[]);
    export_type::<PdfAuditResult>(
        &out_dir,
        &[
            TypeImport {
                name: "PdfAuditQuality",
                file: "PdfAuditQuality",
            },
            TypeImport {
                name: "PdfAuditSuggestedProfile",
                file: "PdfAuditSuggestedProfile",
            },
        ],
        &[],
    );
    export_type::<CleaningConfig>(
        &out_dir,
        &[
            TypeImport {
                name: "ReplacementRule",
                file: "ReplacementRule",
            },
            TypeImport {
                name: "RemovalRule",
                file: "RemovalRule",
            },
            TypeImport {
                name: "TableExtractionStrategy",
                file: "TableExtractionStrategy",
            },
            TypeImport {
                name: "PdfEmbeddedTextStrategy",
                file: "PdfEmbeddedTextStrategy",
            },
            TypeImport {
                name: "PdfTextSource",
                file: "PdfTextSource",
            },
            TypeImport {
                name: "PdfOcrQuality",
                file: "PdfOcrQuality",
            },
        ],
        &[
            "ReplacementRule",
            "RemovalRule",
            "TableExtractionStrategy",
            "PdfEmbeddedTextStrategy",
            "PdfTextSource",
            "PdfOcrQuality",
        ],
    );

    export_type::<DocumentType>(&out_dir, &[], &[]);
    export_type::<DocumentRecord>(
        &out_dir,
        &[
            TypeImport {
                name: "DocumentType",
                file: "DocumentType",
            },
            TypeImport {
                name: "ProjectSourceExtractionRoute",
                file: "ProjectSourceExtractionRoute",
            },
            TypeImport {
                name: "ProjectSourcePdfProfile",
                file: "ProjectSourcePdfProfile",
            },
            TypeImport {
                name: "PdfOcrQuality",
                file: "PdfOcrQuality",
            },
        ],
        &[],
    );
    export_type::<DocumentTypeCounts>(&out_dir, &[], &[]);
    export_type::<CorpusSummary>(
        &out_dir,
        &[TypeImport {
            name: "DocumentTypeCounts",
            file: "DocumentTypeCounts",
        }],
        &[],
    );
    export_type::<ScanReport>(
        &out_dir,
        &[
            TypeImport {
                name: "DocumentRecord",
                file: "DocumentRecord",
            },
            TypeImport {
                name: "CorpusSummary",
                file: "CorpusSummary",
            },
        ],
        &[],
    );

    export_type::<DetectedLanguage>(&out_dir, &[], &[]);
    export_type::<ProjectLanguage>(&out_dir, &[], &[]);
    export_type::<LanguageResolution>(&out_dir, &[], &[]);
    export_type::<DocumentLanguage>(
        &out_dir,
        &[
            TypeImport {
                name: "DetectedLanguage",
                file: "DetectedLanguage",
            },
            TypeImport {
                name: "LanguageResolution",
                file: "LanguageResolution",
            },
        ],
        &[],
    );
    export_type::<CreateCorpusProjectRequest>(
        &out_dir,
        &[TypeImport {
            name: "ProjectLanguage",
            file: "ProjectLanguage",
        }],
        &[],
    );
    export_type::<ActiveProject>(
        &out_dir,
        &[TypeImport {
            name: "ProjectLanguage",
            file: "ProjectLanguage",
        }],
        &[],
    );

    export_type::<ProjectSourceKind>(&out_dir, &[], &[]);
    export_type::<ProjectSourceStatus>(&out_dir, &[], &[]);
    export_type::<ProjectSourceExtractionRoute>(&out_dir, &[], &[]);
    export_type::<ProjectSourceImportPolicy>(&out_dir, &[], &[]);
    export_type::<ProjectSourcePdfProfile>(&out_dir, &[], &[]);
    export_type::<ProjectSource>(
        &out_dir,
        &[
            TypeImport {
                name: "ProjectSourceKind",
                file: "ProjectSourceKind",
            },
            TypeImport {
                name: "ProjectSourceStatus",
                file: "ProjectSourceStatus",
            },
            TypeImport {
                name: "ProjectSourceExtractionRoute",
                file: "ProjectSourceExtractionRoute",
            },
            TypeImport {
                name: "PdfOcrQuality",
                file: "PdfOcrQuality",
            },
            TypeImport {
                name: "ProjectSourcePdfProfile",
                file: "ProjectSourcePdfProfile",
            },
            TypeImport {
                name: "FileIntakeDecision",
                file: "FileIntakeDecision",
            },
        ],
        &[],
    );
    export_type::<ProjectSourceManifest>(
        &out_dir,
        &[TypeImport {
            name: "ProjectSource",
            file: "ProjectSource",
        }],
        &[],
    );
    export_type::<ProjectSourceStatusCounts>(&out_dir, &[], &[]);
    export_type::<ProjectSourceKindCounts>(&out_dir, &[], &[]);
    export_type::<ProjectSourceSummary>(
        &out_dir,
        &[
            TypeImport {
                name: "ProjectSourceStatusCounts",
                file: "ProjectSourceStatusCounts",
            },
            TypeImport {
                name: "ProjectSourceKindCounts",
                file: "ProjectSourceKindCounts",
            },
        ],
        &[],
    );
    export_type::<ProjectSourcePage>(
        &out_dir,
        &[
            TypeImport {
                name: "ProjectSource",
                file: "ProjectSource",
            },
            TypeImport {
                name: "ProjectSourceSummary",
                file: "ProjectSourceSummary",
            },
        ],
        &[],
    );
    export_type::<ProjectSourceSelectionDescriptor>(&out_dir, &[], &[]);
    export_type::<ProjectSourceSelectionViewport>(
        &out_dir,
        &[TypeImport {
            name: "ProjectSource",
            file: "ProjectSource",
        }],
        &[],
    );
    export_type::<ProjectSourcePreviewItem>(
        &out_dir,
        &[
            TypeImport {
                name: "ProjectSource",
                file: "ProjectSource",
            },
            TypeImport {
                name: "FilePreview",
                file: "FilePreview",
            },
        ],
        &[],
    );
    export_type::<ProjectSourcePreviewViewport>(
        &out_dir,
        &[TypeImport {
            name: "ProjectSourcePreviewItem",
            file: "ProjectSourcePreviewItem",
        }],
        &[],
    );
    export_type::<ProjectSourceUpdate>(
        &out_dir,
        &[TypeImport {
            name: "ProjectSourceManifest",
            file: "ProjectSourceManifest",
        }],
        &[],
    );
    export_type::<ProjectSourceImportReview>(
        &out_dir,
        &[TypeImport {
            name: "ProjectSource",
            file: "ProjectSource",
        }],
        &[],
    );

    export_type::<CleaningOperation>(&out_dir, &[], &[]);
    export_type::<RemovedTextExample>(&out_dir, &[], &[]);
    export_type::<RemovalSummary>(
        &out_dir,
        &[
            TypeImport {
                name: "CleaningOperation",
                file: "CleaningOperation",
            },
            TypeImport {
                name: "RemovalRuleSource",
                file: "RemovalRuleSource",
            },
            TypeImport {
                name: "RemovedTextExample",
                file: "RemovedTextExample",
            },
        ],
        &[],
    );
    export_type::<SkippedRuleNotice>(
        &out_dir,
        &[TypeImport {
            name: "RemovalRuleSource",
            file: "RemovalRuleSource",
        }],
        &[],
    );
    export_type::<CleaningCount>(
        &out_dir,
        &[TypeImport {
            name: "CleaningOperation",
            file: "CleaningOperation",
        }],
        &[],
    );
    export_type::<ReasonCount>(&out_dir, &[], &[]);
    export_type::<CleaningReport>(
        &out_dir,
        &[
            TypeImport {
                name: "RemovalSummary",
                file: "RemovalSummary",
            },
            TypeImport {
                name: "SkippedRuleNotice",
                file: "SkippedRuleNotice",
            },
            TypeImport {
                name: "CleaningCount",
                file: "CleaningCount",
            },
            TypeImport {
                name: "ReasonCount",
                file: "ReasonCount",
            },
        ],
        &[],
    );

    export_type::<PreviewWarningKind>(&out_dir, &[], &[]);
    export_type::<PreviewWarning>(
        &out_dir,
        &[TypeImport {
            name: "PreviewWarningKind",
            file: "PreviewWarningKind",
        }],
        &[],
    );
    export_type::<FilePreview>(
        &out_dir,
        &[
            TypeImport {
                name: "DocumentType",
                file: "DocumentType",
            },
            TypeImport {
                name: "PreviewWarning",
                file: "PreviewWarning",
            },
            TypeImport {
                name: "CleaningReport",
                file: "CleaningReport",
            },
        ],
        &[],
    );
    export_type::<CombinedPreview>(
        &out_dir,
        &[
            TypeImport {
                name: "FilePreview",
                file: "FilePreview",
            },
            TypeImport {
                name: "PreviewWarning",
                file: "PreviewWarning",
            },
            TypeImport {
                name: "CleaningReport",
                file: "CleaningReport",
            },
        ],
        &[],
    );

    export_type::<SearchHit>(&out_dir, &[], &[]);
    export_type::<SearchResult>(
        &out_dir,
        &[TypeImport {
            name: "SearchHit",
            file: "SearchHit",
        }],
        &[],
    );

    export_type::<ExportWarningKind>(&out_dir, &[], &[]);
    export_type::<ExportWarning>(
        &out_dir,
        &[TypeImport {
            name: "ExportWarningKind",
            file: "ExportWarningKind",
        }],
        &[],
    );
    export_type::<SourceEncoding>(&out_dir, &[], &[]);
    export_type::<DecodeStrategy>(&out_dir, &[], &[]);
    export_type::<ManifestFileRecord>(
        &out_dir,
        &[
            TypeImport {
                name: "DocumentType",
                file: "DocumentType",
            },
            TypeImport {
                name: "SourceEncoding",
                file: "SourceEncoding",
            },
            TypeImport {
                name: "DecodeStrategy",
                file: "DecodeStrategy",
            },
        ],
        &[],
    );
    export_type::<UnicodeNormalizationForm>(&out_dir, &[], &[]);
    export_type::<TokenizationConfig>(
        &out_dir,
        &[TypeImport {
            name: "UnicodeNormalizationForm",
            file: "UnicodeNormalizationForm",
        }],
        &[],
    );
    export_type::<TokenizationManifest>(
        &out_dir,
        &[TypeImport {
            name: "TokenizationConfig",
            file: "TokenizationConfig",
        }],
        &[],
    );
    export_type::<AnalysisDocumentSelection>(&out_dir, &[], &[]);
    export_type::<OverviewDistributionMetric>(&out_dir, &[], &[]);
    export_type::<OverviewHistogramRule>(&out_dir, &[], &[]);
    export_type::<OverviewDistributionScale>(&out_dir, &[], &[]);
    export_type::<OverviewQqReference>(&out_dir, &[], &[]);
    export_type::<OverviewDistributionQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "OverviewDistributionMetric",
                file: "OverviewDistributionMetric",
            },
            TypeImport {
                name: "OverviewHistogramRule",
                file: "OverviewHistogramRule",
            },
            TypeImport {
                name: "OverviewDistributionScale",
                file: "OverviewDistributionScale",
            },
            TypeImport {
                name: "OverviewQqReference",
                file: "OverviewQqReference",
            },
        ],
        &[],
    );
    export_type::<OverviewDistributionBin>(&out_dir, &[], &[]);
    export_type::<OverviewEcdfPoint>(&out_dir, &[], &[]);
    export_type::<OverviewQqPoint>(&out_dir, &[], &[]);
    export_type::<OverviewDistributionWitness>(&out_dir, &[], &[]);
    export_type::<OverviewDistributionResult>(
        &out_dir,
        &[
            TypeImport {
                name: "OverviewDistributionMetric",
                file: "OverviewDistributionMetric",
            },
            TypeImport {
                name: "OverviewDistributionScale",
                file: "OverviewDistributionScale",
            },
            TypeImport {
                name: "OverviewHistogramRule",
                file: "OverviewHistogramRule",
            },
            TypeImport {
                name: "OverviewDistributionBin",
                file: "OverviewDistributionBin",
            },
            TypeImport {
                name: "OverviewEcdfPoint",
                file: "OverviewEcdfPoint",
            },
            TypeImport {
                name: "OverviewQqReference",
                file: "OverviewQqReference",
            },
            TypeImport {
                name: "OverviewQqPoint",
                file: "OverviewQqPoint",
            },
            TypeImport {
                name: "OverviewDistributionWitness",
                file: "OverviewDistributionWitness",
            },
        ],
        &[],
    );
    export_type::<OverviewDistributionEvidenceQuery>(
        &out_dir,
        &[TypeImport {
            name: "OverviewDistributionMetric",
            file: "OverviewDistributionMetric",
        }],
        &[],
    );
    export_type::<OverviewDistributionEvidenceRow>(&out_dir, &[], &[]);
    export_type::<OverviewDistributionEvidencePage>(
        &out_dir,
        &[TypeImport {
            name: "OverviewDistributionEvidenceRow",
            file: "OverviewDistributionEvidenceRow",
        }],
        &[],
    );
    export_type::<AnalysisInputSource>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewTotals>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewPopulation>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewDocument>(&out_dir, &[], &[]);
    export_type::<LengthHistogramBin>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewBalance>(
        &out_dir,
        &[TypeImport {
            name: "LengthHistogramBin",
            file: "LengthHistogramBin",
        }],
        &[],
    );
    export_type::<CorpusOverviewExtractionQuality>(&out_dir, &[], &[]);
    export_type::<FrequencySpectrumPoint>(&out_dir, &[], &[]);
    export_type::<MattrWitness>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewMattrDistribution>(
        &out_dir,
        &[TypeImport {
            name: "MattrWitness",
            file: "MattrWitness",
        }],
        &[],
    );
    export_type::<CorpusOverviewLexicalSpectrum>(
        &out_dir,
        &[
            TypeImport {
                name: "FrequencySpectrumPoint",
                file: "FrequencySpectrumPoint",
            },
            TypeImport {
                name: "CorpusOverviewMattrDistribution",
                file: "CorpusOverviewMattrDistribution",
            },
        ],
        &[],
    );
    export_type::<CumulativeCoveragePoint>(&out_dir, &[], &[]);
    export_type::<CoverageTargetCrossing>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewFrequencyConcentration>(
        &out_dir,
        &[
            TypeImport {
                name: "CumulativeCoveragePoint",
                file: "CumulativeCoveragePoint",
            },
            TypeImport {
                name: "CoverageTargetCrossing",
                file: "CoverageTargetCrossing",
            },
        ],
        &[],
    );
    export_type::<RankFrequencyPoint>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewRankFrequency>(
        &out_dir,
        &[TypeImport {
            name: "RankFrequencyPoint",
            file: "RankFrequencyPoint",
        }],
        &[],
    );
    export_type::<MeanVocabularyGrowthPoint>(&out_dir, &[], &[]);
    export_type::<VocabularyGrowthPoint>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewVocabularyGrowth>(
        &out_dir,
        &[
            TypeImport {
                name: "MeanVocabularyGrowthPoint",
                file: "MeanVocabularyGrowthPoint",
            },
            TypeImport {
                name: "VocabularyGrowthPoint",
                file: "VocabularyGrowthPoint",
            },
        ],
        &[],
    );
    export_type::<DispersionProfileBucket>(&out_dir, &[], &[]);
    export_type::<DispersionWitnessKind>(&out_dir, &[], &[]);
    export_type::<DispersionWitness>(
        &out_dir,
        &[TypeImport {
            name: "DispersionWitnessKind",
            file: "DispersionWitnessKind",
        }],
        &[],
    );
    export_type::<CorpusOverviewDispersionPlane>(
        &out_dir,
        &[TypeImport {
            name: "DispersionWitness",
            file: "DispersionWitness",
        }],
        &[],
    );
    export_type::<DispersionRosterEntry>(&out_dir, &[], &[]);
    export_type::<UniversalType>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewDispersion>(
        &out_dir,
        &[
            TypeImport {
                name: "DispersionProfileBucket",
                file: "DispersionProfileBucket",
            },
            TypeImport {
                name: "CorpusOverviewDispersionPlane",
                file: "CorpusOverviewDispersionPlane",
            },
            TypeImport {
                name: "DispersionRosterEntry",
                file: "DispersionRosterEntry",
            },
            TypeImport {
                name: "UniversalType",
                file: "UniversalType",
            },
        ],
        &[],
    );
    export_type::<CorpusOverviewFindingKind>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewFindingSeverity>(&out_dir, &[], &[]);
    export_type::<CorpusOverviewFinding>(
        &out_dir,
        &[
            TypeImport {
                name: "CorpusOverviewFindingKind",
                file: "CorpusOverviewFindingKind",
            },
            TypeImport {
                name: "CorpusOverviewFindingSeverity",
                file: "CorpusOverviewFindingSeverity",
            },
        ],
        &[],
    );
    export_type::<CorpusOverviewReading>(
        &out_dir,
        &[TypeImport {
            name: "CorpusOverviewFinding",
            file: "CorpusOverviewFinding",
        }],
        &[],
    );
    export_type::<CorpusOverviewBuild>(&out_dir, &[], &[]);
    let overview_imports = [
        TypeImport {
            name: "AnalysisInputSource",
            file: "AnalysisInputSource",
        },
        TypeImport {
            name: "CorpusOverviewTotals",
            file: "CorpusOverviewTotals",
        },
        TypeImport {
            name: "CorpusOverviewPopulation",
            file: "CorpusOverviewPopulation",
        },
        TypeImport {
            name: "CorpusOverviewDocument",
            file: "CorpusOverviewDocument",
        },
        TypeImport {
            name: "CorpusOverviewBalance",
            file: "CorpusOverviewBalance",
        },
        TypeImport {
            name: "LengthHistogramBin",
            file: "LengthHistogramBin",
        },
        TypeImport {
            name: "CorpusOverviewExtractionQuality",
            file: "CorpusOverviewExtractionQuality",
        },
        TypeImport {
            name: "CorpusOverviewLexicalSpectrum",
            file: "CorpusOverviewLexicalSpectrum",
        },
        TypeImport {
            name: "MattrWitness",
            file: "MattrWitness",
        },
        TypeImport {
            name: "CorpusOverviewMattrDistribution",
            file: "CorpusOverviewMattrDistribution",
        },
        TypeImport {
            name: "CorpusOverviewFrequencyConcentration",
            file: "CorpusOverviewFrequencyConcentration",
        },
        TypeImport {
            name: "CumulativeCoveragePoint",
            file: "CumulativeCoveragePoint",
        },
        TypeImport {
            name: "CoverageTargetCrossing",
            file: "CoverageTargetCrossing",
        },
        TypeImport {
            name: "FrequencySpectrumPoint",
            file: "FrequencySpectrumPoint",
        },
        TypeImport {
            name: "RankFrequencyPoint",
            file: "RankFrequencyPoint",
        },
        TypeImport {
            name: "CorpusOverviewRankFrequency",
            file: "CorpusOverviewRankFrequency",
        },
        TypeImport {
            name: "MeanVocabularyGrowthPoint",
            file: "MeanVocabularyGrowthPoint",
        },
        TypeImport {
            name: "VocabularyGrowthPoint",
            file: "VocabularyGrowthPoint",
        },
        TypeImport {
            name: "CorpusOverviewVocabularyGrowth",
            file: "CorpusOverviewVocabularyGrowth",
        },
        TypeImport {
            name: "CorpusOverviewDispersion",
            file: "CorpusOverviewDispersion",
        },
        TypeImport {
            name: "DispersionProfileBucket",
            file: "DispersionProfileBucket",
        },
        TypeImport {
            name: "DispersionWitnessKind",
            file: "DispersionWitnessKind",
        },
        TypeImport {
            name: "DispersionWitness",
            file: "DispersionWitness",
        },
        TypeImport {
            name: "CorpusOverviewDispersionPlane",
            file: "CorpusOverviewDispersionPlane",
        },
        TypeImport {
            name: "DispersionRosterEntry",
            file: "DispersionRosterEntry",
        },
        TypeImport {
            name: "UniversalType",
            file: "UniversalType",
        },
        TypeImport {
            name: "CorpusOverviewFindingKind",
            file: "CorpusOverviewFindingKind",
        },
        TypeImport {
            name: "CorpusOverviewFindingSeverity",
            file: "CorpusOverviewFindingSeverity",
        },
        TypeImport {
            name: "CorpusOverviewFinding",
            file: "CorpusOverviewFinding",
        },
        TypeImport {
            name: "CorpusOverviewReading",
            file: "CorpusOverviewReading",
        },
        TypeImport {
            name: "CorpusOverviewBuild",
            file: "CorpusOverviewBuild",
        },
    ];
    let overview_re_exports = overview_imports
        .iter()
        .map(|overview_import| overview_import.name)
        .collect::<Vec<_>>();
    export_type::<CorpusOverview>(&out_dir, &overview_imports, &overview_re_exports);
    export_type::<FrequencyMatchMode>(&out_dir, &[], &[]);
    export_type::<FrequencyTokenClass>(&out_dir, &[], &[]);
    export_type::<FrequencySortKey>(&out_dir, &[], &[]);
    export_type::<SortDirection>(&out_dir, &[], &[]);
    export_type::<FrequencyGroupMode>(&out_dir, &[], &[]);
    export_type::<FrequencyNoticeKind>(&out_dir, &[], &[]);
    export_type::<FrequencyNotice>(
        &out_dir,
        &[TypeImport {
            name: "FrequencyNoticeKind",
            file: "FrequencyNoticeKind",
        }],
        &[],
    );
    export_type::<FrequencyQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "AnalysisDocumentSelection",
                file: "AnalysisDocumentSelection",
            },
            TypeImport {
                name: "FrequencyMatchMode",
                file: "FrequencyMatchMode",
            },
            TypeImport {
                name: "FrequencyTokenClass",
                file: "FrequencyTokenClass",
            },
            TypeImport {
                name: "FrequencyGroupMode",
                file: "FrequencyGroupMode",
            },
            TypeImport {
                name: "FrequencySortKey",
                file: "FrequencySortKey",
            },
            TypeImport {
                name: "SortDirection",
                file: "SortDirection",
            },
        ],
        &[],
    );
    export_type::<FrequencyTermItem>(&out_dir, &[], &[]);
    export_type::<FrequencyPage>(
        &out_dir,
        &[
            TypeImport {
                name: "FrequencyTermItem",
                file: "FrequencyTermItem",
            },
            TypeImport {
                name: "FrequencyNotice",
                file: "FrequencyNotice",
            },
        ],
        &[],
    );
    export_type::<AnnotatedFrequencyMode>(&out_dir, &[], &[]);
    export_type::<AnnotationCacheState>(&out_dir, &[], &[]);
    export_type::<AnnotationCacheAvailability>(
        &out_dir,
        &[TypeImport {
            name: "AnnotationCacheState",
            file: "AnnotationCacheState",
        }],
        &[],
    );
    export_type::<AnnotatedFrequencyQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "AnalysisDocumentSelection",
                file: "AnalysisDocumentSelection",
            },
            TypeImport {
                name: "AnnotatedFrequencyMode",
                file: "AnnotatedFrequencyMode",
            },
            TypeImport {
                name: "FrequencyMatchMode",
                file: "FrequencyMatchMode",
            },
            TypeImport {
                name: "FrequencySortKey",
                file: "FrequencySortKey",
            },
            TypeImport {
                name: "SortDirection",
                file: "SortDirection",
            },
        ],
        &[],
    );
    export_type::<AnnotatedTermSelector>(&out_dir, &[], &[]);
    export_type::<AnnotatedTermDistributionQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "AnalysisDocumentSelection",
                file: "AnalysisDocumentSelection",
            },
            TypeImport {
                name: "AnnotatedTermSelector",
                file: "AnnotatedTermSelector",
            },
        ],
        &[],
    );
    export_type::<PosFrequencyRow>(&out_dir, &[], &[]);
    export_type::<LexFrequencyRow>(&out_dir, &[], &[]);
    export_type::<AnnotatedFrequencyResult>(
        &out_dir,
        &[
            TypeImport {
                name: "AnnotatedFrequencyMode",
                file: "AnnotatedFrequencyMode",
            },
            TypeImport {
                name: "AnnotationCacheAvailability",
                file: "AnnotationCacheAvailability",
            },
            TypeImport {
                name: "PosFrequencyRow",
                file: "PosFrequencyRow",
            },
            TypeImport {
                name: "LexFrequencyRow",
                file: "LexFrequencyRow",
            },
        ],
        &[],
    );
    export_type::<TermDistributionItem>(&out_dir, &[], &[]);
    export_type::<TermDistributionPage>(
        &out_dir,
        &[TypeImport {
            name: "TermDistributionItem",
            file: "TermDistributionItem",
        }],
        &[],
    );
    export_type::<CoverageCurvePoint>(&out_dir, &[], &[]);
    export_type::<DispersionPercentiles>(&out_dir, &[], &[]);
    export_type::<DispersionReference>(&out_dir, &[], &[]);
    export_type::<DispersionBand>(
        &out_dir,
        &[TypeImport {
            name: "DispersionPercentiles",
            file: "DispersionPercentiles",
        }],
        &[],
    );
    export_type::<ProfileType>(&out_dir, &[], &[]);
    export_type::<ProfileTypeList>(
        &out_dir,
        &[TypeImport {
            name: "ProfileType",
            file: "ProfileType",
        }],
        &[],
    );
    export_type::<CorpusProfile>(
        &out_dir,
        &[
            TypeImport {
                name: "FrequencySpectrumPoint",
                file: "FrequencySpectrumPoint",
            },
            TypeImport {
                name: "CoverageCurvePoint",
                file: "CoverageCurvePoint",
            },
            TypeImport {
                name: "DispersionBand",
                file: "DispersionBand",
            },
            TypeImport {
                name: "ProfileTypeList",
                file: "ProfileTypeList",
            },
        ],
        &[],
    );
    export_type::<VocabularyMap>(
        &out_dir,
        &[TypeImport {
            name: "DispersionReference",
            file: "DispersionReference",
        }],
        &[],
    );
    export_type::<DocumentGroup>(&out_dir, &[], &[]);
    export_type::<KeynessQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "AnalysisDocumentSelection",
                file: "AnalysisDocumentSelection",
            },
            TypeImport {
                name: "FrequencyTokenClass",
                file: "FrequencyTokenClass",
            },
        ],
        &[],
    );
    export_type::<KeynessGroup>(&out_dir, &[], &[]);
    export_type::<KeynessSide>(&out_dir, &[], &[]);
    export_type::<KeynessRow>(
        &out_dir,
        &[TypeImport {
            name: "KeynessSide",
            file: "KeynessSide",
        }],
        &[],
    );
    export_type::<KeynessResult>(
        &out_dir,
        &[
            TypeImport {
                name: "KeynessGroup",
                file: "KeynessGroup",
            },
            TypeImport {
                name: "KeynessRow",
                file: "KeynessRow",
            },
        ],
        &[],
    );
    export_type::<KeynessWordQuery>(
        &out_dir,
        &[TypeImport {
            name: "KeynessQuery",
            file: "KeynessQuery",
        }],
        &[],
    );
    export_type::<KeynessPreviewsQuery>(
        &out_dir,
        &[TypeImport {
            name: "KeynessQuery",
            file: "KeynessQuery",
        }],
        &[],
    );
    export_type::<KeynessPreview>(&out_dir, &[], &[]);
    export_type::<KeynessPreviewsResult>(
        &out_dir,
        &[TypeImport {
            name: "KeynessPreview",
            file: "KeynessPreview",
        }],
        &[],
    );
    export_type::<KeynessTextCount>(&out_dir, &[], &[]);
    export_type::<KeynessSubcorpusCount>(&out_dir, &[], &[]);
    export_type::<KeynessShuffleResult>(&out_dir, &[], &[]);
    export_type::<KeynessWordResult>(
        &out_dir,
        &[
            TypeImport {
                name: "KeynessTextCount",
                file: "KeynessTextCount",
            },
            TypeImport {
                name: "KeynessSubcorpusCount",
                file: "KeynessSubcorpusCount",
            },
            TypeImport {
                name: "KeynessShuffleResult",
                file: "KeynessShuffleResult",
            },
        ],
        &[],
    );
    export_type::<UniversalPos>(&out_dir, &[], &[]);
    export_type::<KeynessPartsQuery>(
        &out_dir,
        &[TypeImport {
            name: "AnalysisDocumentSelection",
            file: "AnalysisDocumentSelection",
        }],
        &[],
    );
    export_type::<KeynessPartsGroup>(&out_dir, &[], &[]);
    export_type::<KeynessPartsRow>(
        &out_dir,
        &[TypeImport {
            name: "UniversalPos",
            file: "UniversalPos",
        }],
        &[],
    );
    export_type::<KeynessPartsResult>(
        &out_dir,
        &[
            TypeImport {
                name: "KeynessPartsGroup",
                file: "KeynessPartsGroup",
            },
            TypeImport {
                name: "KeynessPartsRow",
                file: "KeynessPartsRow",
            },
        ],
        &[],
    );
    export_type::<KeynessPartQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "KeynessPartsQuery",
                file: "KeynessPartsQuery",
            },
            TypeImport {
                name: "UniversalPos",
                file: "UniversalPos",
            },
        ],
        &[],
    );
    export_type::<KeynessPartWord>(&out_dir, &[], &[]);
    export_type::<KeynessPartResult>(
        &out_dir,
        &[
            TypeImport {
                name: "KeynessPartWord",
                file: "KeynessPartWord",
            },
            TypeImport {
                name: "KeynessTextCount",
                file: "KeynessTextCount",
            },
            TypeImport {
                name: "UniversalPos",
                file: "UniversalPos",
            },
        ],
        &[],
    );
    export_type::<KeynessBand>(&out_dir, &[], &[]);
    export_type::<KeynessChanceResult>(
        &out_dir,
        &[TypeImport {
            name: "KeynessBand",
            file: "KeynessBand",
        }],
        &[],
    );
    export_type::<GroupFrequencyQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "FrequencyTokenClass",
                file: "FrequencyTokenClass",
            },
            TypeImport {
                name: "FrequencyGroupMode",
                file: "FrequencyGroupMode",
            },
        ],
        &[],
    );
    export_type::<GroupFrequencyRow>(&out_dir, &[], &[]);
    export_type::<GroupFrequencyResult>(
        &out_dir,
        &[
            TypeImport {
                name: "GroupFrequencyRow",
                file: "GroupFrequencyRow",
            },
            TypeImport {
                name: "FrequencyNotice",
                file: "FrequencyNotice",
            },
        ],
        &[],
    );
    export_type::<AnnotatedGroupFrequencyQuery>(
        &out_dir,
        &[TypeImport {
            name: "AnnotatedTermSelector",
            file: "AnnotatedTermSelector",
        }],
        &[],
    );
    export_type::<AnnotatedGroupFrequencyResult>(&out_dir, &[], &[]);
    export_type::<FrequencyRowSelector>(
        &out_dir,
        &[TypeImport {
            name: "FrequencyTokenClass",
            file: "FrequencyTokenClass",
        }],
        &[],
    );
    export_type::<FrequencyRowQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "AnalysisDocumentSelection",
                file: "AnalysisDocumentSelection",
            },
            TypeImport {
                name: "FrequencyRowSelector",
                file: "FrequencyRowSelector",
            },
        ],
        &[],
    );
    export_type::<TermForm>(&out_dir, &[], &[]);
    export_type::<TermForms>(
        &out_dir,
        &[TypeImport {
            name: "TermForm",
            file: "TermForm",
        }],
        &[],
    );
    export_type::<TermTopDocuments>(
        &out_dir,
        &[TypeImport {
            name: "TermDistributionItem",
            file: "TermDistributionItem",
        }],
        &[],
    );
    export_type::<corpuswright_core::analysis::ConcordancePhase>(&out_dir, &[], &[]);
    export_type::<corpuswright_core::analysis::ConcordanceProgress>(
        &out_dir,
        &[TypeImport {
            name: "ConcordancePhase",
            file: "ConcordancePhase",
        }],
        &[],
    );
    export_type::<ConcordanceSortKey>(&out_dir, &[], &[]);
    export_type::<ConcordanceContextFilterDirection>(&out_dir, &[], &[]);
    export_type::<ConcordanceQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "AnalysisDocumentSelection",
                file: "AnalysisDocumentSelection",
            },
            TypeImport {
                name: "ConcordanceContextFilterDirection",
                file: "ConcordanceContextFilterDirection",
            },
            TypeImport {
                name: "ConcordanceSortKey",
                file: "ConcordanceSortKey",
            },
        ],
        &[],
    );
    export_type::<ConcordanceRow>(&out_dir, &[], &[]);
    export_type::<ConcordanceExpansionQuery>(&out_dir, &[], &[]);
    export_type::<ConcordanceExpansionResult>(&out_dir, &[], &[]);
    export_type::<ConcordanceDistributionItem>(&out_dir, &[], &[]);
    export_type::<ConcordanceDistributionPage>(
        &out_dir,
        &[TypeImport {
            name: "ConcordanceDistributionItem",
            file: "ConcordanceDistributionItem",
        }],
        &[],
    );
    export_type::<ConcordanceResult>(
        &out_dir,
        &[
            TypeImport {
                name: "ConcordanceSortKey",
                file: "ConcordanceSortKey",
            },
            TypeImport {
                name: "ConcordanceRow",
                file: "ConcordanceRow",
            },
            TypeImport {
                name: "ConcordanceDistributionPage",
                file: "ConcordanceDistributionPage",
            },
        ],
        &[],
    );
    export_type::<ConcordanceProfileQuery>(
        &out_dir,
        &[TypeImport {
            name: "AnalysisDocumentSelection",
            file: "AnalysisDocumentSelection",
        }],
        &[],
    );
    export_type::<ConcordanceGroupProfile>(&out_dir, &[], &[]);
    export_type::<ConcordanceNeighbour>(&out_dir, &[], &[]);
    export_type::<ConcordanceProfile>(
        &out_dir,
        &[
            TypeImport {
                name: "ConcordanceGroupProfile",
                file: "ConcordanceGroupProfile",
            },
            TypeImport {
                name: "ConcordanceNeighbour",
                file: "ConcordanceNeighbour",
            },
        ],
        &[],
    );
    export_type::<ConcordanceCollocationDirection>(&out_dir, &[], &[]);
    export_type::<ConcordanceCollocationMeasure>(&out_dir, &[], &[]);
    export_type::<ConcordanceCollocationSortKey>(&out_dir, &[], &[]);
    export_type::<ConcordanceCollocationQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "AnalysisDocumentSelection",
                file: "AnalysisDocumentSelection",
            },
            TypeImport {
                name: "ConcordanceCollocationDirection",
                file: "ConcordanceCollocationDirection",
            },
            TypeImport {
                name: "ConcordanceCollocationMeasure",
                file: "ConcordanceCollocationMeasure",
            },
            TypeImport {
                name: "ConcordanceCollocationSortKey",
                file: "ConcordanceCollocationSortKey",
            },
            TypeImport {
                name: "SortDirection",
                file: "SortDirection",
            },
        ],
        &[],
    );
    export_type::<ConcordanceCollocatePositionCounts>(&out_dir, &[], &[]);
    export_type::<ConcordanceCollocateRow>(
        &out_dir,
        &[TypeImport {
            name: "ConcordanceCollocatePositionCounts",
            file: "ConcordanceCollocatePositionCounts",
        }],
        &[],
    );
    export_type::<ConcordanceCollocationResult>(
        &out_dir,
        &[
            TypeImport {
                name: "ConcordanceCollocationDirection",
                file: "ConcordanceCollocationDirection",
            },
            TypeImport {
                name: "ConcordanceCollocationMeasure",
                file: "ConcordanceCollocationMeasure",
            },
            TypeImport {
                name: "ConcordanceCollocationSortKey",
                file: "ConcordanceCollocationSortKey",
            },
            TypeImport {
                name: "SortDirection",
                file: "SortDirection",
            },
            TypeImport {
                name: "ConcordanceCollocateRow",
                file: "ConcordanceCollocateRow",
            },
        ],
        &[],
    );
    export_type::<ExportSpeakerLabels>(&out_dir, &[], &[]);
    export_type::<ExportManifest>(
        &out_dir,
        &[
            TypeImport {
                name: "ExportSpeakerLabels",
                file: "ExportSpeakerLabels",
            },
            TypeImport {
                name: "ExportPreparationExclusions",
                file: "ExportPreparationExclusions",
            },
            TypeImport {
                name: "CleaningConfig",
                file: "CleaningConfig",
            },
            TypeImport {
                name: "ManifestFileRecord",
                file: "ManifestFileRecord",
            },
            TypeImport {
                name: "TokenizationManifest",
                file: "TokenizationManifest",
            },
        ],
        &[],
    );
    export_type::<ExportReport>(
        &out_dir,
        &[
            TypeImport {
                name: "ManifestFileRecord",
                file: "ManifestFileRecord",
            },
            TypeImport {
                name: "ExportWarning",
                file: "ExportWarning",
            },
            TypeImport {
                name: "ExportManifest",
                file: "ExportManifest",
            },
        ],
        &[],
    );

    export_type::<RepeatedArtifactScanConfig>(&out_dir, &[], &[]);
    export_type::<RepeatedArtifactScanPhase>(&out_dir, &[], &[]);
    export_type::<RepeatedArtifactScanProgress>(
        &out_dir,
        &[TypeImport {
            name: "RepeatedArtifactScanPhase",
            file: "RepeatedArtifactScanPhase",
        }],
        &[],
    );
    export_type::<RepeatedArtifactMemoryStage>(&out_dir, &[], &[]);
    export_type::<RepeatedArtifactScanError>(
        &out_dir,
        &[TypeImport {
            name: "RepeatedArtifactMemoryStage",
            file: "RepeatedArtifactMemoryStage",
        }],
        &[],
    );
    export_type::<RepeatedArtifactKind>(&out_dir, &[], &[]);
    export_type::<ArtifactRiskLabel>(&out_dir, &[], &[]);
    export_type::<CandidateContentClass>(&out_dir, &[], &[]);
    export_type::<CandidateTextProfile>(&out_dir, &[], &[]);
    export_type::<CandidateTextSignalLabel>(&out_dir, &[], &[]);
    export_type::<PositionSummary>(&out_dir, &[], &[]);
    export_type::<RepeatedArtifactExample>(&out_dir, &[], &[]);
    export_type::<RepeatedArtifactCandidate>(
        &out_dir,
        &[
            TypeImport {
                name: "RepeatedArtifactKind",
                file: "RepeatedArtifactKind",
            },
            TypeImport {
                name: "PositionSummary",
                file: "PositionSummary",
            },
            TypeImport {
                name: "ArtifactRiskLabel",
                file: "ArtifactRiskLabel",
            },
            TypeImport {
                name: "CandidateContentClass",
                file: "CandidateContentClass",
            },
            TypeImport {
                name: "CandidateTextProfile",
                file: "CandidateTextProfile",
            },
            TypeImport {
                name: "CandidateTextSignalLabel",
                file: "CandidateTextSignalLabel",
            },
            TypeImport {
                name: "RepeatedArtifactExample",
                file: "RepeatedArtifactExample",
            },
        ],
        &[],
    );
    export_type::<RepeatedArtifactMatcherKind>(&out_dir, &[], &[]);
    export_type::<RepeatedArtifactPromotion>(
        &out_dir,
        &[
            TypeImport {
                name: "RepeatedArtifactMatcherKind",
                file: "RepeatedArtifactMatcherKind",
            },
            TypeImport {
                name: "RemovalScope",
                file: "RemovalScope",
            },
            TypeImport {
                name: "RemovalRule",
                file: "RemovalRule",
            },
        ],
        &[],
    );
    export_type::<RepeatedArtifactScanDiagnostics>(&out_dir, &[], &[]);
    export_type::<RepeatedArtifactScanReport>(
        &out_dir,
        &[
            TypeImport {
                name: "RepeatedArtifactCandidate",
                file: "RepeatedArtifactCandidate",
            },
            TypeImport {
                name: "RepeatedArtifactScanDiagnostics",
                file: "RepeatedArtifactScanDiagnostics",
            },
            TypeImport {
                name: "RepeatedArtifactPromotion",
                file: "RepeatedArtifactPromotion",
            },
        ],
        &[],
    );

    export_type::<PassageScanConfig>(&out_dir, &[], &[]);
    export_type::<PassagePlace>(&out_dir, &[], &[]);
    export_type::<PassagePosition>(&out_dir, &[], &[]);
    export_type::<PassageKind>(&out_dir, &[], &[]);
    export_type::<PassageReason>(&out_dir, &[], &[]);
    export_type::<RepeatedPassage>(
        &out_dir,
        &[
            TypeImport {
                name: "PassageKind",
                file: "PassageKind",
            },
            TypeImport {
                name: "PassageReason",
                file: "PassageReason",
            },
            TypeImport {
                name: "PassagePosition",
                file: "PassagePosition",
            },
            TypeImport {
                name: "PassagePlace",
                file: "PassagePlace",
            },
        ],
        &[],
    );
    export_type::<RepeatedLine>(
        &out_dir,
        &[
            TypeImport {
                name: "PassageKind",
                file: "PassageKind",
            },
            TypeImport {
                name: "PassageReason",
                file: "PassageReason",
            },
            TypeImport {
                name: "PassagePosition",
                file: "PassagePosition",
            },
            TypeImport {
                name: "PassagePlace",
                file: "PassagePlace",
            },
        ],
        &[],
    );
    export_type::<RepeatedPassageReport>(
        &out_dir,
        &[
            TypeImport {
                name: "RepeatedPassage",
                file: "RepeatedPassage",
            },
            TypeImport {
                name: "RepeatedLine",
                file: "RepeatedLine",
            },
        ],
        &[],
    );

    export_type::<PreparationRule>(&out_dir, &[], &[]);
    export_type::<CleaningRuleEffect>(
        &out_dir,
        &[TypeImport {
            name: "PreparationRule",
            file: "PreparationRule",
        }],
        &[],
    );
    export_type::<PreparationLineRange>(&out_dir, &[], &[]);
    export_type::<PreparationExclusions>(
        &out_dir,
        &[TypeImport {
            name: "PreparationLineRange",
            file: "PreparationLineRange",
        }],
        &[],
    );
    export_type::<PreparationBlockKind>(&out_dir, &[], &[]);
    export_type::<PreparationBlock>(
        &out_dir,
        &[TypeImport {
            name: "PreparationBlockKind",
            file: "PreparationBlockKind",
        }],
        &[],
    );
    export_type::<PreparationTextSummary>(
        &out_dir,
        &[TypeImport {
            name: "PreparationLineRange",
            file: "PreparationLineRange",
        }],
        &[],
    );

    export_type::<SpeakerLabelForm>(&out_dir, &[], &[]);
    export_type::<SpeakerLabel>(
        &out_dir,
        &[TypeImport {
            name: "SpeakerLabelForm",
            file: "SpeakerLabelForm",
        }],
        &[],
    );
    export_type::<CountedSpeakerLabel>(
        &out_dir,
        &[TypeImport {
            name: "SpeakerLabel",
            file: "SpeakerLabel",
        }],
        &[],
    );
    export_type::<SourceSpeakerLabels>(
        &out_dir,
        &[TypeImport {
            name: "SpeakerLabel",
            file: "SpeakerLabel",
        }],
        &[],
    );
    export_type::<TextSpeakerLabels>(
        &out_dir,
        &[TypeImport {
            name: "CountedSpeakerLabel",
            file: "CountedSpeakerLabel",
        }],
        &[],
    );
    export_type::<SpeakerLabelPlace>(&out_dir, &[], &[]);
    export_type::<SpeakerLabelPlaces>(
        &out_dir,
        &[
            TypeImport {
                name: "SpeakerLabel",
                file: "SpeakerLabel",
            },
            TypeImport {
                name: "SpeakerLabelPlace",
                file: "SpeakerLabelPlace",
            },
        ],
        &[],
    );
    export_type::<WrittenSpeakerLabels>(
        &out_dir,
        &[
            TypeImport {
                name: "CountedSpeakerLabel",
                file: "CountedSpeakerLabel",
            },
            TypeImport {
                name: "SourceSpeakerLabels",
                file: "SourceSpeakerLabels",
            },
        ],
        &[],
    );
    export_type::<StoredPreparationExclusion>(
        &out_dir,
        &[
            TypeImport {
                name: "PreparationLineRange",
                file: "PreparationLineRange",
            },
            TypeImport {
                name: "SpeakerLabel",
                file: "SpeakerLabel",
            },
        ],
        &[],
    );
    export_type::<PreparationExclusionSet>(
        &out_dir,
        &[TypeImport {
            name: "StoredPreparationExclusion",
            file: "StoredPreparationExclusion",
        }],
        &[],
    );
    export_type::<PreparationExclusionReport>(
        &out_dir,
        &[
            TypeImport {
                name: "PreparationExclusionSet",
                file: "PreparationExclusionSet",
            },
            TypeImport {
                name: "SourceSpeakerLabels",
                file: "SourceSpeakerLabels",
            },
            TypeImport {
                name: "PreparationExclusions",
                file: "PreparationExclusions",
            },
        ],
        &[],
    );
    export_type::<ExportPreparationExclusions>(&out_dir, &[], &[]);
    export_type::<AnnotationCacheBuildPhase>(&out_dir, &[], &[]);
    export_type::<AnnotationCacheBuildProgress>(
        &out_dir,
        &[TypeImport {
            name: "AnnotationCacheBuildPhase",
            file: "AnnotationCacheBuildPhase",
        }],
        &[],
    );
    export_type::<AnnotationCacheBuildReport>(&out_dir, &[], &[]);
    export_type::<AnnotationCacheBuildError>(&out_dir, &[], &[]);

    export_type::<NgramsSegmentRole>(&out_dir, &[], &[]);
    export_type::<NgramsFieldSegment>(
        &out_dir,
        &[TypeImport {
            name: "NgramsSegmentRole",
            file: "NgramsSegmentRole",
        }],
        &[],
    );
    export_type::<NgramsParsedField>(
        &out_dir,
        &[TypeImport {
            name: "NgramsFieldSegment",
            file: "NgramsFieldSegment",
        }],
        &[],
    );
    export_type::<NgramsNeighbourKind>(&out_dir, &[], &[]);
    export_type::<NgramsRatePoint>(&out_dir, &[], &[]);
    export_type::<NgramsRatioToFirst>(&out_dir, &[], &[]);
    export_type::<NgramsShareInterval>(&out_dir, &[], &[]);
    export_type::<NgramsPairAssociation>(&out_dir, &[], &[]);
    export_type::<NgramsQuerySummary>(
        &out_dir,
        &[
            TypeImport {
                name: "NgramsRatePoint",
                file: "NgramsRatePoint",
            },
            TypeImport {
                name: "NgramsRatioToFirst",
                file: "NgramsRatioToFirst",
            },
            TypeImport {
                name: "NgramsPairAssociation",
                file: "NgramsPairAssociation",
            },
        ],
        &[],
    );
    export_type::<NgramsBreakdownRow>(
        &out_dir,
        &[TypeImport {
            name: "NgramsRatePoint",
            file: "NgramsRatePoint",
        }],
        &[],
    );
    export_type::<NgramsBaseQuery>(
        &out_dir,
        &[TypeImport {
            name: "AnalysisDocumentSelection",
            file: "AnalysisDocumentSelection",
        }],
        &[],
    );
    export_type::<NgramsSummaryResult>(
        &out_dir,
        &[
            TypeImport {
                name: "NgramsFieldSegment",
                file: "NgramsFieldSegment",
            },
            TypeImport {
                name: "NgramsQuerySummary",
                file: "NgramsQuerySummary",
            },
            TypeImport {
                name: "NgramsShareInterval",
                file: "NgramsShareInterval",
            },
            TypeImport {
                name: "NgramsBreakdownRow",
                file: "NgramsBreakdownRow",
            },
        ],
        &[],
    );
    export_type::<NgramsPlacesQuery>(
        &out_dir,
        &[TypeImport {
            name: "AnalysisDocumentSelection",
            file: "AnalysisDocumentSelection",
        }],
        &[],
    );
    export_type::<NgramsStripPart>(&out_dir, &[], &[]);
    export_type::<NgramsPlacesResult>(
        &out_dir,
        &[TypeImport {
            name: "NgramsStripPart",
            file: "NgramsStripPart",
        }],
        &[],
    );
    export_type::<NgramsNeighboursQuery>(
        &out_dir,
        &[TypeImport {
            name: "AnalysisDocumentSelection",
            file: "AnalysisDocumentSelection",
        }],
        &[],
    );
    export_type::<NgramsSingleNeighbour>(
        &out_dir,
        &[TypeImport {
            name: "NgramsNeighbourKind",
            file: "NgramsNeighbourKind",
        }],
        &[],
    );
    export_type::<NgramsContrastNeighbour>(
        &out_dir,
        &[TypeImport {
            name: "NgramsNeighbourKind",
            file: "NgramsNeighbourKind",
        }],
        &[],
    );
    export_type::<NgramsNeighboursResult>(
        &out_dir,
        &[
            TypeImport {
                name: "NgramsSingleNeighbour",
                file: "NgramsSingleNeighbour",
            },
            TypeImport {
                name: "NgramsContrastNeighbour",
                file: "NgramsContrastNeighbour",
            },
        ],
        &[],
    );
    export_type::<NgramsFormsQuery>(
        &out_dir,
        &[TypeImport {
            name: "AnalysisDocumentSelection",
            file: "AnalysisDocumentSelection",
        }],
        &[],
    );
    export_type::<NgramsFormRow>(&out_dir, &[], &[]);
    export_type::<NgramsQueryForms>(
        &out_dir,
        &[TypeImport {
            name: "NgramsFormRow",
            file: "NgramsFormRow",
        }],
        &[],
    );
    export_type::<NgramsFormsResult>(
        &out_dir,
        &[TypeImport {
            name: "NgramsQueryForms",
            file: "NgramsQueryForms",
        }],
        &[],
    );
    export_type::<NgramsLineSort>(&out_dir, &[], &[]);
    export_type::<NgramsLineFilter>(
        &out_dir,
        &[TypeImport {
            name: "NgramsNeighbourKind",
            file: "NgramsNeighbourKind",
        }],
        &[],
    );
    export_type::<NgramsLinesQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "AnalysisDocumentSelection",
                file: "AnalysisDocumentSelection",
            },
            TypeImport {
                name: "NgramsLineFilter",
                file: "NgramsLineFilter",
            },
            TypeImport {
                name: "NgramsLineSort",
                file: "NgramsLineSort",
            },
        ],
        &[],
    );
    export_type::<NgramsLineItem>(
        &out_dir,
        &[TypeImport {
            name: "ConcordanceRow",
            file: "ConcordanceRow",
        }],
        &[],
    );
    export_type::<NgramsLinesResult>(
        &out_dir,
        &[TypeImport {
            name: "NgramsLineItem",
            file: "NgramsLineItem",
        }],
        &[],
    );
    export_type::<NgramsTimeQuery>(
        &out_dir,
        &[TypeImport {
            name: "AnalysisDocumentSelection",
            file: "AnalysisDocumentSelection",
        }],
        &[],
    );
    export_type::<NgramsTimeBin>(&out_dir, &[], &[]);
    export_type::<NgramsTimeResult>(
        &out_dir,
        &[TypeImport {
            name: "NgramsTimeBin",
            file: "NgramsTimeBin",
        }],
        &[],
    );
    export_type::<NgramsSequenceSort>(&out_dir, &[], &[]);
    export_type::<NgramsSequenceQuery>(
        &out_dir,
        &[
            TypeImport {
                name: "AnalysisDocumentSelection",
                file: "AnalysisDocumentSelection",
            },
            TypeImport {
                name: "NgramsSequenceSort",
                file: "NgramsSequenceSort",
            },
        ],
        &[],
    );
    export_type::<NgramsSequenceRow>(&out_dir, &[], &[]);
    export_type::<NgramsSequenceResult>(
        &out_dir,
        &[TypeImport {
            name: "NgramsSequenceRow",
            file: "NgramsSequenceRow",
        }],
        &[],
    );

    eprintln!("Done.");
}
