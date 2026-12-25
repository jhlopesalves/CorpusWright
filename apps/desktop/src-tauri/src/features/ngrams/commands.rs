use crate::features::analysis::state::AnalysisState;
use crate::features::concordance::service::warm_concordance_index_with_languages;
use crate::features::concordance::state::{
    ConcordanceIndexContextKey, ConcordanceIndexContextState,
};
use crate::features::corpus::state::CorpusState;
use crate::features::sources::concordance_document_from_record;
use crate::runtime::identity::IndexIdentity;
use crate::runtime::sync::lock_recover;
use corpuswright_core::CancellationToken;
use corpuswright_core::analysis::{
    AnalysisCorpus, ConcordanceDocument, NgramsBaseQuery, NgramsCorpusSlice, NgramsFormsQuery,
    NgramsFormsResult, NgramsLinesQuery, NgramsLinesResult, NgramsNeighboursQuery,
    NgramsNeighboursResult, NgramsParsedField, NgramsPlacesQuery, NgramsPlacesResult,
    NgramsSequenceCache, NgramsSequenceQuery, NgramsSequenceResult, NgramsSummaryResult,
    NgramsTextProvider, NgramsTimeQuery, NgramsTimeResult, StopwordLanguage,
    cleaning_config_signature, parse_ngrams_input, query_ngrams_forms, query_ngrams_lines,
    query_ngrams_neighbours, query_ngrams_places, query_ngrams_summary, query_ngrams_time,
};
use corpuswright_core::corpus::DocumentRecord;
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::sources::cache::ExtractionCache;
use corpuswright_core::text::tokenisation::TokenizationConfig;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Weak};

const CANCELLED: &str = "N-grams request was cancelled.";

struct CachedSlice {
    identity: IndexIdentity,
    corpus: Weak<AnalysisCorpus>,
    slice: Arc<NgramsCorpusSlice>,
}

type SliceCache = Arc<Mutex<Option<CachedSlice>>>;

#[derive(Default)]
pub(crate) struct NgramsState {
    active_job: Mutex<CancellationToken>,
    sequence_cache: Mutex<Option<(IndexIdentity, NgramsSequenceCache)>>,
    slice_cache: SliceCache,
}

impl NgramsState {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    fn begin_job(&self) -> CancellationToken {
        let mut guard = lock_recover(&self.active_job, "ngrams active job");
        guard.cancel();
        let next = CancellationToken::new();
        *guard = next.clone();
        next
    }

    pub(crate) fn cancel(&self) {
        lock_recover(&self.active_job, "ngrams active job").cancel();
    }

    fn query_sequences(
        &self,
        identity: &IndexIdentity,
        slice: &NgramsCorpusSlice,
        query: &NgramsSequenceQuery,
    ) -> NgramsSequenceResult {
        let mut guard = lock_recover(&self.sequence_cache, "ngrams sequence cache");
        if guard.as_ref().is_none_or(|(key, _)| key != identity) {
            *guard = Some((identity.clone(), NgramsSequenceCache::new()));
        }
        let (_, cache) = guard.as_mut().expect("sequence cache inserted above");
        cache.query(slice, query)
    }
}

struct DesktopTextProvider {
    records: Vec<Option<DocumentRecord>>,
    project_root: Option<PathBuf>,
    cleaning_config: CleaningConfig,
    cache: ExtractionCache,
}

impl NgramsTextProvider for DesktopTextProvider {
    fn document_text(&self, document_index: usize) -> Option<String> {
        let record = self.records.get(document_index)?.as_ref()?;
        concordance_document_from_record(
            record,
            document_index,
            self.project_root.as_deref(),
            &self.cleaning_config,
            &self.cache,
        )
        .map(|doc| doc.text)
    }
}

struct PreparedNgramsContext {
    identity: IndexIdentity,
    corpus: Arc<AnalysisCorpus>,
    records: Vec<Option<DocumentRecord>>,
    project_root: Option<PathBuf>,
    cleaning_config: CleaningConfig,
    cache: ExtractionCache,
    index_context: crate::features::concordance::state::ConcordanceIndexContextHandle,
    cancellation: CancellationToken,
    slice_cache: SliceCache,
}

impl PreparedNgramsContext {
    fn build_slice(self) -> Result<Arc<NgramsCorpusSlice>, String> {
        if self.cancellation.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        let corpus_key = Arc::downgrade(&self.corpus);
        {
            let guard = lock_recover(&self.slice_cache, "N-grams slice cache");
            if let Some(cached) = guard.as_ref()
                && cached.identity == self.identity
                && Weak::ptr_eq(&cached.corpus, &corpus_key)
            {
                return Ok(cached.slice.clone());
            }
        }
        let tokenization = TokenizationConfig::default();
        let resolve = |document_index: usize| -> Option<ConcordanceDocument> {
            self.records
                .get(document_index)
                .and_then(Option::as_ref)
                .and_then(|record| {
                    concordance_document_from_record(
                        record,
                        document_index,
                        self.project_root.as_deref(),
                        &self.cleaning_config,
                        &self.cache,
                    )
                })
        };
        let context_key = ConcordanceIndexContextKey {
            index: self.identity.clone(),
        };
        let document_languages: Vec<Option<String>> = (0..self.records.len())
            .map(|doc_id| {
                self.corpus
                    .document_summary(doc_id)
                    .and_then(|summary| summary.language.clone())
            })
            .collect();
        let (index, _) = warm_concordance_index_with_languages(
            self.records.len(),
            &tokenization,
            &self.index_context,
            &context_key,
            &self.cancellation,
            resolve,
            &document_languages,
            |_| {},
        )
        .map_err(|error| error.to_string())?;
        if self.cancellation.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        let first_lang = self
            .corpus
            .document_summaries()
            .next()
            .and_then(|summary| summary.language.as_deref());
        let language = StopwordLanguage::from_subtag(first_lang);
        let texts: Arc<dyn NgramsTextProvider> = Arc::new(DesktopTextProvider {
            records: self.records,
            project_root: self.project_root,
            cleaning_config: self.cleaning_config,
            cache: self.cache,
        });
        let slice = Arc::new(NgramsCorpusSlice::from_analysis_and_index(
            self.corpus.documents_signature().to_string(),
            String::new(),
            language,
            &self.corpus,
            &index,
            None,
            None,
            None,
            false,
            None,
            texts,
        ));
        let mut guard = lock_recover(&self.slice_cache, "N-grams slice cache");
        if self.cancellation.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        *guard = Some(CachedSlice {
            identity: self.identity,
            corpus: corpus_key,
            slice: slice.clone(),
        });
        Ok(slice)
    }
}

fn prepare_ngrams(
    corpus_version: u64,
    cleaning_config: &CleaningConfig,
    corpus: &tauri::State<'_, CorpusState>,
    analysis: &tauri::State<'_, AnalysisState>,
    cache: &tauri::State<'_, ExtractionCache>,
    index_context: &tauri::State<'_, ConcordanceIndexContextState>,
    ngrams: &tauri::State<'_, NgramsState>,
) -> Result<PreparedNgramsContext, String> {
    let analysis_corpus = analysis.corpus(cleaning_config)?;
    let (records, project_root) =
        corpus.analysis_records_and_root(&analysis_corpus, corpus_version)?;
    let identity = IndexIdentity::from_ipc(
        corpus_version,
        cleaning_config_signature(cleaning_config),
        analysis_corpus.documents_signature(),
    );
    let cancellation = ngrams.begin_job();
    Ok(PreparedNgramsContext {
        identity,
        corpus: analysis_corpus,
        records,
        project_root,
        cleaning_config: cleaning_config.clone(),
        cache: cache.for_preparation(cleaning_config)?,
        index_context: index_context.context_handle(),
        cancellation,
        slice_cache: ngrams.slice_cache.clone(),
    })
}

#[tauri::command]
pub(crate) fn parse_ngrams_input_command(input: String) -> NgramsParsedField {
    let parsed = parse_ngrams_input(&input);
    NgramsParsedField {
        segments: parsed.segments,
        omitted_queries: parsed.omitted_queries,
    }
}

#[tauri::command]
pub(crate) fn cancel_ngrams_command(ngrams: tauri::State<'_, NgramsState>) {
    ngrams.cancel();
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn query_ngrams_summary_command(
    query: NgramsBaseQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    ngrams: tauri::State<'_, NgramsState>,
) -> Result<NgramsSummaryResult, String> {
    let prepared = prepare_ngrams(
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &index_context,
        &ngrams,
    )?;
    let cancel = prepared.cancellation.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let slice = prepared.build_slice()?;
        let result = query_ngrams_summary(std::slice::from_ref(slice.as_ref()), &query);
        if cancel.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        Ok(result)
    })
    .await
    .map_err(|error| format!("N-grams summary task failed: {error}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn query_ngrams_places_command(
    query: NgramsPlacesQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    ngrams: tauri::State<'_, NgramsState>,
) -> Result<NgramsPlacesResult, String> {
    let prepared = prepare_ngrams(
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &index_context,
        &ngrams,
    )?;
    let cancel = prepared.cancellation.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let slice = prepared.build_slice()?;
        let result = query_ngrams_places(std::slice::from_ref(slice.as_ref()), &query);
        if cancel.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        Ok(result)
    })
    .await
    .map_err(|error| format!("N-grams dispersion task failed: {error}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn query_ngrams_neighbours_command(
    query: NgramsNeighboursQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    ngrams: tauri::State<'_, NgramsState>,
) -> Result<NgramsNeighboursResult, String> {
    let prepared = prepare_ngrams(
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &index_context,
        &ngrams,
    )?;
    let cancel = prepared.cancellation.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let slice = prepared.build_slice()?;
        let result = query_ngrams_neighbours(std::slice::from_ref(slice.as_ref()), &query);
        if cancel.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        Ok(result)
    })
    .await
    .map_err(|error| format!("N-grams neighbouring words task failed: {error}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn query_ngrams_forms_command(
    query: NgramsFormsQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    ngrams: tauri::State<'_, NgramsState>,
) -> Result<NgramsFormsResult, String> {
    let prepared = prepare_ngrams(
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &index_context,
        &ngrams,
    )?;
    let cancel = prepared.cancellation.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let slice = prepared.build_slice()?;
        let result = query_ngrams_forms(std::slice::from_ref(slice.as_ref()), &query);
        if cancel.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        Ok(result)
    })
    .await
    .map_err(|error| format!("N-grams forms task failed: {error}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn query_ngrams_lines_command(
    query: NgramsLinesQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    ngrams: tauri::State<'_, NgramsState>,
) -> Result<NgramsLinesResult, String> {
    let prepared = prepare_ngrams(
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &index_context,
        &ngrams,
    )?;
    let cancel = prepared.cancellation.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let slice = prepared.build_slice()?;
        let result = query_ngrams_lines(
            std::slice::from_ref(slice.as_ref()),
            &query,
            &TokenizationConfig::default(),
        );
        if cancel.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        Ok(result)
    })
    .await
    .map_err(|error| format!("N-grams lines task failed: {error}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn query_ngrams_time_command(
    query: NgramsTimeQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    ngrams: tauri::State<'_, NgramsState>,
) -> Result<NgramsTimeResult, String> {
    let prepared = prepare_ngrams(
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &index_context,
        &ngrams,
    )?;
    let cancel = prepared.cancellation.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let slice = prepared.build_slice()?;
        let result = query_ngrams_time(std::slice::from_ref(slice.as_ref()), &query);
        if cancel.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        Ok(result)
    })
    .await
    .map_err(|error| format!("N-grams time task failed: {error}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn query_ngrams_sequences_command(
    query: NgramsSequenceQuery,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    analysis: tauri::State<'_, AnalysisState>,
    cache: tauri::State<'_, ExtractionCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    ngrams: tauri::State<'_, NgramsState>,
    app: tauri::AppHandle,
) -> Result<NgramsSequenceResult, String> {
    use tauri::Manager;
    let prepared = prepare_ngrams(
        corpus_version,
        &cleaning_config,
        &corpus,
        &analysis,
        &cache,
        &index_context,
        &ngrams,
    )?;
    let identity = prepared.identity.clone();
    let cancel = prepared.cancellation.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let slice = prepared.build_slice()?;
        let state = app.state::<NgramsState>();
        let result = state.query_sequences(&identity, &slice, &query);
        if cancel.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        Ok(result)
    })
    .await
    .map_err(|error| format!("N-grams recurrent sequences task failed: {error}"))?
}
