//! Runtime-independent arguments and preparation shared by the desktop and browser.
use super::{
    AnalysisBuildOptions, AnalysisCorpus, AnalysisInputProvenance, AnalysisInputResolution,
    ConcordanceDocument, CorpusOverviewContext, cleaning_config_signature,
};
use crate::{CleaningConfig, DocumentRecord, TokenizationConfig};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisBuildRequest {
    pub indices: Option<Vec<usize>>,
    pub corpus_version: u64,
    pub build_signature: String,
    pub cleaning_config: CleaningConfig,
}

pub struct AnalysisBuildEnvironment {
    pub built_at: String,
    pub overview_context: CorpusOverviewContext,
    pub udpipe_model_dir: Option<PathBuf>,
    pub language_overrides: HashMap<usize, String>,
    pub annotation_cache_root: Option<PathBuf>,
}

impl AnalysisBuildEnvironment {
    pub fn options(
        self,
        build_signature: String,
        cleaning_config: &CleaningConfig,
    ) -> AnalysisBuildOptions {
        AnalysisBuildOptions {
            built_at: self.built_at,
            build_signature,
            processing_config_signature: cleaning_config_signature(cleaning_config),
            overview_context: self.overview_context,
            udpipe_model_dir: self.udpipe_model_dir,
            force_compute_hashes: false,
            language_overrides: self.language_overrides,
            tokenization: TokenizationConfig::default(),
            annotation_cache_root: self.annotation_cache_root,
        }
    }
}

pub fn checked_corpus<'a>(
    corpus: Option<&'a AnalysisCorpus>,
    cleaning_config: &CleaningConfig,
) -> Result<&'a AnalysisCorpus, String> {
    let corpus =
        corpus.ok_or_else(|| "Build the analysis corpus before querying it.".to_string())?;
    if corpus.is_stale_for_cleaning_config(cleaning_config) {
        return Err("The analysis corpus is stale because processing settings changed. Rebuild it before querying.".into());
    }
    Ok(corpus)
}

pub fn concordance_document(
    record: &DocumentRecord,
    document_index: usize,
    resolution: AnalysisInputResolution,
) -> Option<ConcordanceDocument> {
    let text = match resolution.provenance {
        AnalysisInputProvenance::Processed | AnalysisInputProvenance::SourceTextFallback => {
            resolution.text
        }
        AnalysisInputProvenance::EmptyOrFailed => None,
    }
    .filter(|value| !value.trim().is_empty())?;
    let source_path = record.source_path.to_string_lossy().into_owned();
    let relative_path = record.relative_path.to_string_lossy().into_owned();
    Some(ConcordanceDocument {
        document_index,
        source_path: source_path.clone(),
        display_name: if relative_path.is_empty() {
            source_path
        } else {
            relative_path
        },
        text,
    })
}
