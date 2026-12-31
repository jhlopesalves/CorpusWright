//! In-memory runtime for the shared corpus analysis and concordance APIs.
use corpuswright_core::analysis::commands::{
    AnalysisBuildEnvironment, AnalysisBuildRequest, checked_corpus, concordance_document,
};
use corpuswright_core::analysis::*;
use corpuswright_core::sources::cache::{
    CacheEntry, DocumentText, DocumentTextMode, document_text_from_cache_entry,
    document_text_with_labels,
};
use corpuswright_core::text::speaker_labels::{
    CountedSpeakerLabel, SpeakerLabel, recurring_labels,
};
use corpuswright_core::{
    CancellationToken, CleaningConfig, DocumentRecord, DocumentType, ProjectLanguage,
    TokenizationConfig, resolve_effective_document_languages,
};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Component, PathBuf};
use std::sync::Arc;

#[cfg(feature = "projects")]
pub mod app;
#[cfg(all(feature = "projects", target_arch = "wasm32"))]
pub use app::BrowserAppWorkspace;
#[cfg(all(feature = "projects", target_arch = "wasm32"))]
mod project_file;

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

struct Source {
    record: DocumentRecord,
    original: CacheEntry,
    credit: Option<corpuswright_core::playground::TextCredit>,
    labels: SourceLabels,
}

/// Which speaker labels of a text are not counted.
enum SourceLabels {
    /// Those that its package declares. They are already between marks in the text.
    Packaged,
    /// Those that the person left out.
    Chosen(Vec<SpeakerLabel>),
}

impl Source {
    fn resolve(&self, config: &CleaningConfig) -> AnalysisInputResolution {
        resolve_analysis_input(
            &self.record,
            config,
            |record, cleaning| match &self.labels {
                SourceLabels::Packaged => document_text_from_cache_entry(
                    record,
                    cleaning,
                    DocumentTextMode::Processed,
                    self.original.clone(),
                    None,
                )
                .map(|document| document.text),
                SourceLabels::Chosen(labels) => {
                    Ok(
                        document_text_with_labels(record, cleaning, self.original.clone(), labels)
                            .into_analysis_text(),
                    )
                }
            },
            |record, cleaning| {
                document_text_from_cache_entry(
                    record,
                    cleaning,
                    DocumentTextMode::Original,
                    self.original.clone(),
                    None,
                )
                .map(DocumentText::into_analysis_text)
            },
        )
    }
}

/// The speaker labels that the rule finds in one text.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FoundSpeakerLabels {
    path: PathBuf,
    labels: Vec<CountedSpeakerLabel>,
}

pub struct Workspace {
    language: ProjectLanguage,
    sources: Vec<Source>,
    corpus: Option<AnalysisCorpus>,
    keyness_chance: Option<KeynessChanceWork>,
    keyness_work: Option<KeynessWork>,
    #[cfg(feature = "benchmark")]
    benchmark_vocabulary: Option<corpuswright_core::analysis::keyness::BenchmarkVocabulary>,
    documents: Vec<ConcordanceDocument>,
    search: ConcordanceSearchContext,
    corpus_version: Option<u64>,
    package_sha: Option<String>,
    collocations: Option<(
        (
            AnalysisDocumentSelection,
            ConcordanceCollocationAggregationSignature,
        ),
        ConcordanceCollocationAggregate,
    )>,
    ngrams_sequence_cache: NgramsSequenceCache,
    ngrams_lemmas: Option<Arc<NgramsLemmaMap>>,
    ngrams_id: String,
    ngrams_name: String,
    ngrams_dates_comparable: bool,
    ngrams_slice: Option<NgramsCorpusSlice>,
    ngrams_extra: Vec<NgramsCorpusSlice>,
    ngrams_combined: Vec<NgramsCorpusSlice>,
    ngrams_group: Option<StopwordLanguage>,
}

fn argument<T: DeserializeOwned>(args: &Value, name: &str) -> Result<T, String> {
    serde_json::from_value(args.get(name).cloned().unwrap_or(Value::Null))
        .map_err(|error| format!("{name}: {error}"))
}
fn value<T: Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|error| error.to_string())
}

impl Workspace {
    pub fn new(language: &str) -> Result<Self, String> {
        let language = serde_json::from_value(Value::String(language.into()))
            .map_err(|error| error.to_string())?;
        Ok(Self {
            language,
            sources: Vec::new(),
            corpus: None,
            keyness_chance: None,
            keyness_work: None,
            #[cfg(feature = "benchmark")]
            benchmark_vocabulary: None,
            documents: Vec::new(),
            search: ConcordanceSearchContext::default(),
            corpus_version: None,
            package_sha: None,
            collocations: None,
            ngrams_sequence_cache: NgramsSequenceCache::new(),
            ngrams_lemmas: None,
            ngrams_id: String::new(),
            ngrams_name: String::new(),
            ngrams_dates_comparable: false,
            ngrams_slice: None,
            ngrams_extra: Vec::new(),
            ngrams_combined: Vec::new(),
            ngrams_group: None,
        })
    }

    /// Resolve a single benchmark text by the same source and preparation path
    /// as a normal analysis build, without retaining unrelated documents.
    #[cfg(feature = "benchmark")]
    pub fn benchmark_processed_text(
        language: &str,
        path: &str,
        text: String,
        config: &CleaningConfig,
    ) -> Result<String, String> {
        let mut workspace = Self::new(language)?;
        workspace.add_text(path, text)?;
        let resolved = workspace.sources[0].resolve(config);
        resolved
            .text
            .filter(|text| !text.trim().is_empty())
            .ok_or_else(|| "The source has no usable analysis text.".to_string())
    }

    pub fn add_text(&mut self, path: &str, text: String) -> Result<(), String> {
        let path = PathBuf::from(path);
        if path.as_os_str().is_empty()
            || path
                .components()
                .any(|component| !matches!(component, Component::Normal(_)))
            || path.to_string_lossy().contains('\\')
        {
            return Err("Invalid text path.".into());
        }
        if self
            .sources
            .iter()
            .any(|source| source.record.source_path == path)
        {
            return Err("Duplicate text path.".into());
        }
        let record = DocumentRecord {
            source_path: path.clone(),
            relative_path: path,
            document_type: DocumentType::Text,
            size_bytes: text.len() as u64,
            extraction_route: None,
            pdf_profile: None,
            ocr_quality: None,
        };
        self.package_sha = None;
        self.sources.push(Source {
            record,
            original: CacheEntry {
                extracted_text: text,
                warnings: Vec::new(),
                page_count: None,
                page_texts: None,
            },
            credit: None,
            labels: SourceLabels::Chosen(Vec::new()),
        });
        self.corpus = None;
        self.documents.clear();
        self.search = ConcordanceSearchContext::default();
        self.collocations = None;
        self.ngrams_sequence_cache.clear();
        self.ngrams_lemmas = None;
        self.ngrams_extra.clear();
        self.ngrams_group = None;
        self.ngrams_id.clear();
        self.ngrams_name.clear();
        self.ngrams_dates_comparable = false;
        self.ngrams_slice = None;
        self.ngrams_combined.clear();
        Ok(())
    }

    pub fn add_bytes(&mut self, path: &str, bytes: &[u8]) -> Result<usize, String> {
        let extension = std::path::Path::new(path)
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let config = CleaningConfig::default();
        let text = match extension.as_str() {
            "txt" => {
                if bytes.contains(&0) {
                    return Err("Invalid plain text file.".into());
                }
                corpuswright_core::sources::decode::decode_source_bytes(bytes).text
            }
            "html" | "htm" => corpuswright_core::sources::html::extract_html(
                &corpuswright_core::sources::decode::decode_source_bytes(bytes).text,
            ),
            "docx" => {
                corpuswright_core::sources::docx::extract_docx(bytes, &config)
                    .map_err(|error| error.to_string())?
                    .text
            }
            _ => return Err("File type not supported.".into()),
        };
        if text.trim().is_empty() {
            return Err("Empty text.".into());
        }
        let size = text.len();
        let total = self
            .sources
            .iter()
            .map(|source| source.original.extracted_text.len())
            .sum::<usize>();
        if size.saturating_add(total) > 30_000_000 {
            return Err("The texts exceed 30 MB.".into());
        }
        self.add_text(path, text)?;
        Ok(size)
    }

    pub fn read_text(&self, path: &str) -> Result<String, String> {
        self.documents
            .iter()
            .find(|document| document.source_path == path)
            .map(|document| document.text.clone())
            .ok_or("Text not found.".to_string())
    }

    fn found_speaker_labels(&self) -> Vec<FoundSpeakerLabels> {
        self.sources
            .iter()
            .filter(|source| matches!(source.labels, SourceLabels::Chosen(_)))
            .filter_map(|source| {
                recurring_labels(&source.original.extracted_text)
                    .filter(|found| found.speakers)
                    .map(|found| FoundSpeakerLabels {
                        path: source.record.source_path.clone(),
                        labels: found.labels,
                    })
            })
            .collect()
    }

    /// Leaves out of the counts every speaker label that the rule finds, or counts them again. The
    /// analysis has to be built afterwards.
    pub fn count_speaker_labels(&mut self, count: bool) {
        let mut found = if count {
            HashMap::new()
        } else {
            self.found_speaker_labels()
                .into_iter()
                .map(|text| {
                    let labels = text.labels.into_iter().map(|label| label.label).collect();
                    (text.path, labels)
                })
                .collect::<HashMap<_, Vec<_>>>()
        };
        for source in &mut self.sources {
            if let SourceLabels::Chosen(labels) = &mut source.labels {
                *labels = found.remove(&source.record.source_path).unwrap_or_default();
            }
        }
        self.corpus = None;
    }

    pub fn load_package(&mut self, bytes: &[u8], expected_sha: &str) -> Result<Value, String> {
        let package = corpuswright_core::playground::CorpusPackage::read(bytes)?;
        if package.sha256 != expected_sha {
            return Err("Corpus package checksum does not match.".into());
        }
        let language = serde_json::from_value(package.metadata["language"].clone())
            .map_err(|error| error.to_string())?;
        let mut credits = Vec::new();
        let sources = package
            .texts
            .into_iter()
            .map(|text| {
                let credit = text.credit.clone();
                credits.push(text.credit);
                Source {
                    record: text.record,
                    original: CacheEntry {
                        extracted_text: text.text,
                        warnings: Vec::new(),
                        page_count: None,
                        page_texts: None,
                    },
                    credit: Some(credit),
                    labels: SourceLabels::Packaged,
                }
            })
            .collect();
        *self = Self {
            language,
            sources,
            corpus: None,
            keyness_chance: None,
            keyness_work: None,
            #[cfg(feature = "benchmark")]
            benchmark_vocabulary: None,
            documents: Vec::new(),
            search: ConcordanceSearchContext::default(),
            corpus_version: None,
            package_sha: Some(package.sha256),
            collocations: None,
            ngrams_sequence_cache: NgramsSequenceCache::new(),
            ngrams_lemmas: None,
            ngrams_id: package.metadata["id"].as_str().unwrap_or_default().into(),
            ngrams_name: package.metadata["name"].as_str().unwrap_or_default().into(),
            ngrams_dates_comparable: false,
            ngrams_slice: None,
            ngrams_extra: Vec::new(),
            ngrams_combined: Vec::new(),
            ngrams_group: None,
        };
        Ok(json!({"corpus": package.metadata, "credits": credits}))
    }

    pub fn set_ngram_dates(&mut self, comparable: bool) {
        self.ngrams_dates_comparable = self.package_sha.is_some() && comparable;
        self.ngrams_slice = None;
        self.ngrams_combined.clear();
    }

    pub fn attach_ngram_lemmas(&mut self, bytes: &[u8]) -> Result<(), String> {
        if self.package_sha.is_none() {
            return Err("Lemma lists are available only for built-in corpora.".into());
        }
        let raw = std::str::from_utf8(bytes).map_err(|error| error.to_string())?;
        self.ngrams_lemmas = Some(Arc::new(NgramsLemmaMap::from_tsv(raw)?));
        self.ngrams_slice = None;
        self.ngrams_combined.clear();
        self.ngrams_sequence_cache.clear();
        Ok(())
    }

    /// Builds only the surface index, text metadata and lemma families for an additional corpus.
    pub fn add_ngram_package(
        &mut self,
        bytes: &[u8],
        expected_sha: &str,
        lemma_bytes: &[u8],
        has_lemmas: bool,
        expected_texts: usize,
        expected_tokens: usize,
    ) -> Result<Value, String> {
        if self.package_sha.is_none() {
            return Err("Open a built-in corpus first.".into());
        }
        let package = corpuswright_core::playground::CorpusPackage::read(bytes)?;
        if package.sha256 != expected_sha {
            return Err("Additional corpus identity does not match.".into());
        }
        let id = package.metadata["id"]
            .as_str()
            .ok_or("Missing corpus identifier.")?
            .to_owned();
        let name = package.metadata["name"].as_str().unwrap_or(&id).to_owned();
        if id == self.ngrams_id || self.ngrams_extra.iter().any(|slice| slice.id == id) {
            return Err("Corpus is already open.".into());
        }
        let config = CleaningConfig::default();
        let language_code = package.metadata["language"]
            .as_str()
            .ok_or("Missing corpus language.")?;
        if !matches!(language_code, "en" | "pt") {
            return Err("Unsupported corpus group language.".into());
        }
        let language = StopwordLanguage::from_subtag(Some(language_code));
        let mut credits = Vec::with_capacity(package.texts.len());
        let mut documents = Vec::with_capacity(package.texts.len());
        let mut metadata = HashMap::new();
        for (index, text) in package.texts.into_iter().enumerate() {
            let credit = text.credit;
            credits.push(credit.clone());
            let source = Source {
                record: text.record,
                original: CacheEntry {
                    extracted_text: text.text,
                    warnings: Vec::new(),
                    page_count: None,
                    page_texts: None,
                },
                credit: None,
                labels: SourceLabels::Packaged,
            };
            let document = concordance_document(&source.record, index, source.resolve(&config))
                .ok_or("A text is missing from the corpus.")?;
            metadata.insert(
                index,
                (
                    credit.title,
                    Some(credit.subcorpus),
                    NgramsCorpusSlice::parse_year(&credit.date),
                ),
            );
            documents.push(document);
        }
        let lemmas = if has_lemmas {
            let raw = std::str::from_utf8(lemma_bytes).map_err(|error| error.to_string())?;
            Some(Arc::new(NgramsLemmaMap::from_tsv(raw)?))
        } else {
            None
        };
        let slice = NgramsCorpusSlice::from_documents(
            id,
            name,
            language,
            &documents,
            &metadata,
            lemmas,
            false,
            &TokenizationConfig::default(),
        )?;
        if slice.docs.len() != expected_texts || slice.total_tokens() != expected_tokens as u64 {
            return Err("Corpus counts differ from its catalogue.".into());
        }
        self.ngrams_extra.push(slice);
        self.ngrams_combined.clear();
        value(credits)
    }

    pub fn activate_ngram_group(&mut self, language: &str) -> Result<(), String> {
        if !matches!(language, "en" | "pt") {
            return Err("Unsupported corpus group language.".into());
        }
        let group = StopwordLanguage::from_subtag(Some(language));
        if self
            .ngrams_extra
            .iter()
            .any(|slice| slice.language != group)
            || (self.ngrams_extra.is_empty() && self.language.code() != language)
        {
            return Err("Additional corpora do not match the group.".into());
        }
        self.ngrams_group = Some(group);
        self.ngrams_combined.clear();
        Ok(())
    }

    pub fn read_ngram_context(
        &self,
        corpus_id: &str,
        query: ConcordanceExpansionQuery,
    ) -> Result<Value, String> {
        if let Some(slice) = self.ngrams_extra.iter().find(|slice| slice.id == corpus_id) {
            let meta = slice
                .docs
                .iter()
                .find(|doc| doc.document_id == query.document_index)
                .ok_or("Text not found.")?;
            let text = slice
                .texts
                .document_text(query.document_index)
                .ok_or("Text not found.")?;
            let document = ConcordanceDocument {
                document_index: query.document_index,
                source_path: meta.source_path.clone(),
                display_name: meta.display_name.clone(),
                text,
            };
            return value(
                expand_concordance_context(&document, &query, &TokenizationConfig::default())
                    .map_err(|error| error.to_string())?,
            );
        }
        if corpus_id != self.ngrams_id
            && !self
                .ngrams_slice
                .as_ref()
                .is_some_and(|slice| slice.id == corpus_id)
        {
            return Err("Corpus is not open.".into());
        }
        let document = self
            .documents
            .get(query.document_index)
            .ok_or("Text not found.")?;
        value(
            expand_concordance_context(document, &query, &TokenizationConfig::default())
                .map_err(|error| error.to_string())?,
        )
    }

    pub fn clear_ngram_packages(&mut self) {
        self.ngrams_combined.clear();
        self.ngrams_extra.clear();
        self.ngrams_group = None;
    }

    pub fn attach_annotation(&mut self, bytes: &[u8]) -> Result<Value, String> {
        if self.package_sha.is_none() {
            return Err("Annotations are available only for built-in corpora.".into());
        }
        let corpus = self
            .corpus
            .as_mut()
            .ok_or("Build the analysis corpus before querying it.")?;
        let records: Vec<_> = self
            .sources
            .iter()
            .map(|source| source.record.clone())
            .collect();
        let languages = resolve_effective_document_languages(self.language, &records);
        corpuswright_core::annotation::cache::attach_packaged_annotation(
            corpus, &records, &languages, bytes,
        )?;
        self.ngrams_slice = None;
        self.ngrams_combined.clear();
        value(corpus.overview())
    }

    fn build(&mut self, request: AnalysisBuildRequest, built_at: String) -> Result<Value, String> {
        if request.cleaning_config.prepare_exclusions_digest.is_some() {
            return Err("Prepared project exclusions are unavailable in this workspace.".into());
        }
        let records = match request.indices {
            Some(indices) => indices
                .into_iter()
                .map(|index| {
                    self.sources
                        .get(index)
                        .map(|s| s.record.clone())
                        .ok_or_else(|| "Invalid source index.".to_string())
                })
                .collect::<Result<Vec<_>, _>>()?,
            None => self
                .sources
                .iter()
                .map(|source| source.record.clone())
                .collect(),
        };
        if records.is_empty() {
            return Err("No text is available for analysis.".into());
        }
        let by_path: HashMap<_, _> = self
            .sources
            .iter()
            .map(|source| (&source.record.source_path, source))
            .collect();
        let mut options = AnalysisBuildEnvironment {
            built_at,
            overview_context: CorpusOverviewContext {
                sources_in_project: Some(records.len()),
                sources_with_warnings: None,
                failed_sources: 0,
                config_version: None,
                metadata_attached: false,
            },
            udpipe_model_dir: None,
            language_overrides: resolve_effective_document_languages(self.language, &records),
            annotation_cache_root: None,
        }
        .options(request.build_signature, &request.cleaning_config);
        options.force_compute_hashes = self.package_sha.is_some();
        let corpus = build_analysis_corpus(
            &records,
            options,
            &CancellationToken::new(),
            |record| {
                Ok(by_path
                    .get(&record.source_path)
                    .ok_or("A text is missing from the corpus.")?
                    .resolve(&request.cleaning_config))
            },
            |_| {},
        )
        .map_err(|error| error.to_string())?;
        if corpus.document_count() == 0 {
            return Err("No usable text is available for analysis.".into());
        }
        self.documents = corpus
            .document_summaries()
            .map(|summary| {
                let source = by_path
                    .get(&PathBuf::from(&summary.source_path))
                    .ok_or("A text is missing from the corpus.")?;
                concordance_document(
                    &source.record,
                    summary.id,
                    source.resolve(&request.cleaning_config),
                )
                .ok_or("A text is missing from the corpus.")
            })
            .collect::<Result<_, _>>()?;
        self.corpus_version = Some(request.corpus_version);
        self.search = ConcordanceSearchContext::default();
        self.collocations = None;
        self.ngrams_sequence_cache.clear();
        self.ngrams_slice = None;
        self.ngrams_combined.clear();
        self.ngrams_extra.clear();
        self.ngrams_group = None;
        let overview = value(corpus.overview())?;
        self.corpus = Some(corpus);
        #[cfg(feature = "benchmark")]
        {
            self.benchmark_vocabulary = None;
        }
        Ok(overview)
    }

    pub fn command(&mut self, name: &str, args: &Value, built_at: &str) -> Result<Value, String> {
        if name == "build_analysis_corpus_command" {
            self.keyness_chance = None;
            self.keyness_work = None;
            return self.build(argument(args, "request")?, built_at.into());
        }
        if name == "parse_ngrams_input_command" {
            let input: String = argument(args, "input")?;
            let parsed = parse_ngrams_input(&input);
            return value(NgramsParsedField {
                segments: parsed.segments,
                omitted_queries: parsed.omitted_queries,
            });
        }
        if name == "find_speaker_labels" {
            return value(self.found_speaker_labels());
        }
        if name == "count_speaker_labels" {
            self.count_speaker_labels(argument(args, "count")?);
            return Ok(Value::Null);
        }
        if name == "cancel_analysis_build_command"
            || name == "cancel_concordance_command"
            || name == "cancel_ngrams_command"
        {
            return Ok(Value::Null);
        }
        if name == "get_analysis_build_status_command" {
            let config: CleaningConfig = argument(args, "cleaningConfig")?;
            let stale = self
                .corpus
                .as_ref()
                .is_some_and(|corpus| corpus.is_stale_for_cleaning_config(&config));
            return Ok(json!({
                "state": if stale { "stale" } else if self.corpus.is_some() { "ready" } else { "notBuilt" },
                "progress": null,
                "error": null,
                "overview": self.corpus.as_ref().filter(|_| !stale).map(AnalysisCorpus::overview)
            }));
        }
        if name == "cancel_keyness_command" {
            self.keyness_chance = None;
            self.keyness_work = None;
            return Ok(Value::Null);
        }
        if name == "step_keyness" {
            let work = self
                .keyness_work
                .as_mut()
                .ok_or("No Key words comparison is running.")?;
            let result = work.step(256, &CancellationToken::new())?;
            if result.is_some() {
                self.keyness_work = None;
            }
            return value(result);
        }
        if name == "step_keyness_chance" {
            let work = self
                .keyness_chance
                .as_mut()
                .ok_or("No Key words shuffles are running.")?;
            let result = work.step(work.browser_batch(), &CancellationToken::new())?;
            if result.is_some() {
                self.keyness_chance = None;
            }
            return value(result);
        }
        if name == "query_keyness_command" || name == "begin_keyness" {
            self.keyness_chance = None;
            self.keyness_work = None;
        }
        if let Some(version) = args.get("corpusVersion")
            && version.as_u64() != self.corpus_version
        {
            return Err("The corpus has changed. Rebuild it before querying.".into());
        }
        let config: CleaningConfig = argument(args, "cleaningConfig")?;
        let corpus = checked_corpus(self.corpus.as_ref(), &config)?;
        let tokens = TokenizationConfig::default();
        let cancellation = CancellationToken::new();
        let documents = &self.documents;
        let resolve = |index: usize| documents.get(index).cloned();
        match name {
            "prepare_concordance_index" => {
                let lang_code = self.language.code();
                self.search
                    .index_for_provider_with_languages(
                        documents.len(),
                        &tokens,
                        &cancellation,
                        resolve,
                        |_| Some(lang_code),
                        |_| {},
                    )
                    .map_err(|error| error.to_string())?;
                Ok(Value::Null)
            }
            "compute_corpus_overview_command" => value(corpus.overview()),
            "query_corpus_profile_command" => value(query_corpus_profile(corpus)),
            "query_vocabulary_map_command" => value(query_vocabulary_map(
                corpus,
                argument(args, "minimumFrequency")?,
            )),
            "query_document_groups_command" => value(query_document_groups(corpus)),
            #[cfg(feature = "benchmark")]
            "benchmark_keyness_references" => {
                corpuswright_core::analysis::keyness::benchmark_references(
                    corpus,
                    &argument(args, "query")?,
                    argument(args, "plantSeed")?,
                    argument(args, "ratio")?,
                    &cancellation,
                )
            }
            #[cfg(feature = "benchmark")]
            "benchmark_reference_words" => {
                corpuswright_core::analysis::keyness::benchmark_reference_words(
                    corpus,
                    &argument(args, "query")?,
                    argument(args, "plantSeed")?,
                    argument(args, "ratio")?,
                    &cancellation,
                )
            }
            #[cfg(feature = "benchmark")]
            "benchmark_keyness_f" => {
                let query: corpuswright_core::analysis::keyness::KeynessQuery =
                    argument(args, "query")?;
                if self
                    .benchmark_vocabulary
                    .as_ref()
                    .is_none_or(|v| v.token_class() != query.token_class)
                {
                    self.benchmark_vocabulary = Some(
                        corpuswright_core::analysis::keyness::BenchmarkVocabulary::new(
                            corpus,
                            query.token_class,
                        ),
                    );
                }
                self.benchmark_vocabulary
                    .as_ref()
                    .expect("vocabulary prepared")
                    .measure(
                        &query,
                        argument(args, "plantSeed")?,
                        argument(args, "ratio")?,
                    )
            }
            "begin_keyness" => {
                self.keyness_work = Some(KeynessWork::new(
                    corpus,
                    &argument(args, "query")?,
                    &cancellation,
                )?);
                Ok(Value::Null)
            }
            "query_keyness_command" => value(query_keyness(
                corpus,
                &argument(args, "query")?,
                &cancellation,
            )?),
            "begin_keyness_chance" => {
                self.keyness_chance = Some(KeynessChanceWork::new(
                    corpus,
                    &argument(args, "query")?,
                    &cancellation,
                )?);
                Ok(Value::Null)
            }
            "query_keyness_chance_command" => value(query_keyness_chance(
                corpus,
                &argument(args, "query")?,
                &cancellation,
            )?),
            "query_keyness_word_command" => value(query_keyness_word(
                corpus,
                &argument(args, "query")?,
                &cancellation,
            )?),
            "query_keyness_previews_command" => value(query_keyness_previews(
                corpus,
                &argument(args, "query")?,
                &cancellation,
            )?),
            "query_keyness_parts_command" => {
                value(query_keyness_parts(corpus, &argument(args, "query")?)?)
            }
            "query_keyness_part_command" => {
                value(query_keyness_part(corpus, &argument(args, "query")?)?)
            }
            "query_frequency_list_command" => value(
                if args.get("exportRows").and_then(Value::as_bool) == Some(true) {
                    export_frequency_list(corpus, &argument(args, "query")?)
                } else {
                    query_frequency_list(corpus, &argument(args, "query")?)
                },
            ),
            "query_group_frequencies_command" => value(
                if args.get("exportRows").and_then(Value::as_bool) == Some(true) {
                    export_group_frequencies(corpus, &argument(args, "query")?)?
                } else {
                    query_group_frequencies(corpus, &argument(args, "query")?)?
                },
            ),
            "query_annotated_group_frequencies_command" => value(
                if args.get("exportRows").and_then(Value::as_bool) == Some(true) {
                    export_annotated_group_frequencies(corpus, &argument(args, "query")?)?
                } else {
                    query_annotated_group_frequencies(corpus, &argument(args, "query")?)?
                },
            ),
            "query_term_forms_command" => {
                value(query_term_forms(corpus, &argument(args, "query")?)?)
            }
            "query_term_top_documents_command" => {
                value(query_term_top_documents(corpus, &argument(args, "query")?))
            }
            "query_overview_distribution_command" => value(query_overview_distribution(
                corpus,
                &argument(args, "query")?,
            )?),
            "query_overview_distribution_evidence_command" => value(
                query_overview_distribution_evidence(corpus, &argument(args, "query")?)?,
            ),
            "query_analysis_documents_command" => value(query_analysis_documents(
                corpus,
                &argument(args, "selection")?,
                &argument::<String>(args, "query")?,
                argument(args, "offset")?,
                argument(args, "limit")?,
            )),
            "query_term_distribution_command" => value(query_term_distribution(
                corpus,
                &argument::<String>(args, "token")?,
                &serde_json::from_value::<TermDistributionQuery>(args.clone())
                    .map_err(|error| error.to_string())?,
            )),
            "query_annotated_term_distribution_command" => value(
                query_annotated_term_distribution(corpus, &argument(args, "query")?),
            ),
            "query_annotated_frequency_command" => {
                value(
                    (if args.get("exportRows").and_then(Value::as_bool) == Some(true) {
                        export_annotated_frequency
                    } else {
                        query_annotated_frequency
                    })(
                        corpus,
                        &argument(args, "query")?,
                        AnnotationCacheAvailability {
                            state: if corpus.overview().annotation_available {
                                AnnotationCacheState::Ready
                            } else {
                                AnnotationCacheState::Missing
                            },
                            detail: None,
                        },
                    ),
                )
            }
            "search_concordance_command" => {
                let routed = search_concordance_documents_routed_provider(
                    documents.len(),
                    &argument(args, "query")?,
                    &tokens,
                    &mut self.search,
                    resolve,
                    |_| {},
                )
                .map_err(|error| error.to_string())?;
                value(routed.result)
            }
            "expand_concordance_context_command" => {
                let query: ConcordanceExpansionQuery = argument(args, "query")?;
                let document = documents
                    .get(query.document_index)
                    .ok_or("The concordance document no longer matches the result.")?;
                value(
                    expand_concordance_context(document, &query, &tokens)
                        .map_err(|error| error.to_string())?,
                )
            }
            "query_concordance_profile_command" => {
                let (index, _) = self
                    .search
                    .index_for_provider(documents.len(), &tokens, &cancellation, resolve, |_| {})
                    .map_err(|error| error.to_string())?;
                value(
                    query_concordance_profile(
                        corpus,
                        &index,
                        &argument(args, "query")?,
                        &tokens,
                        &cancellation,
                        |_| {},
                    )
                    .map_err(|error| error.to_string())?,
                )
            }
            "query_concordance_collocations_command" => {
                let query: ConcordanceCollocationQuery = argument(args, "query")?;
                let signature = concordance_collocation_aggregation_signature(&query, &tokens)
                    .map_err(|error| error.to_string())?;
                let key = (query.selection.clone(), signature);
                if self
                    .collocations
                    .as_ref()
                    .is_none_or(|(cached, _)| *cached != key)
                {
                    let (index, _) = self
                        .search
                        .index_for_provider(
                            documents.len(),
                            &tokens,
                            &cancellation,
                            resolve,
                            |_| {},
                        )
                        .map_err(|error| error.to_string())?;
                    let (aggregate, _) = aggregate_concordance_collocations_index(
                        index.store(),
                        &query,
                        &tokens,
                        cancellation,
                    )
                    .map_err(|error| error.to_string())?;
                    self.collocations = Some((key, aggregate));
                }
                value(query_concordance_collocations_from_aggregate(
                    &self.collocations.as_ref().expect("aggregate exists").1,
                    &query,
                ))
            }
            "query_ngrams_summary_command"
            | "query_ngrams_places_command"
            | "query_ngrams_neighbours_command"
            | "query_ngrams_forms_command"
            | "query_ngrams_lines_command"
            | "query_ngrams_time_command"
            | "query_ngrams_sequences_command" => {
                if self.ngrams_slice.is_none() {
                    let lang_code = self.language.code();
                    let (index, _) = self
                        .search
                        .index_for_provider_with_languages(
                            documents.len(),
                            &tokens,
                            &cancellation,
                            resolve,
                            |_| Some(lang_code),
                            |_| {},
                        )
                        .map_err(|error| error.to_string())?;
                    let stop_lang = StopwordLanguage::from_subtag(Some(lang_code));
                    let provider: Arc<dyn NgramsTextProvider> =
                        Arc::new(VecDocumentTextProvider(Arc::new(documents.to_vec())));
                    let credits_by_path: HashMap<&str, &corpuswright_core::playground::TextCredit> =
                        self.sources
                            .iter()
                            .filter_map(|source| {
                                source
                                    .credit
                                    .as_ref()
                                    .map(|credit| (credit.file.as_str(), credit))
                            })
                            .collect();
                    let mut subcorpus_labels = HashMap::new();
                    let mut title_labels = HashMap::new();
                    let mut doc_dates = HashMap::new();
                    let mut has_credits = false;
                    for doc in documents {
                        if let Some(credit) = credits_by_path.get(doc.source_path.as_str()) {
                            has_credits = true;
                            if !credit.subcorpus.is_empty() {
                                subcorpus_labels
                                    .insert(doc.document_index, credit.subcorpus.clone());
                            }
                            if !credit.title.is_empty() {
                                title_labels.insert(doc.document_index, credit.title.clone());
                            }
                            doc_dates.insert(
                                doc.document_index,
                                NgramsCorpusSlice::parse_year(&credit.date),
                            );
                        }
                    }
                    self.ngrams_slice = Some(NgramsCorpusSlice::from_analysis_and_index(
                        if self.ngrams_id.is_empty() {
                            corpus.documents_signature().to_string()
                        } else {
                            self.ngrams_id.clone()
                        },
                        self.ngrams_name.clone(),
                        stop_lang,
                        corpus,
                        &index,
                        has_credits.then_some(&subcorpus_labels),
                        has_credits.then_some(&title_labels),
                        has_credits.then_some(&doc_dates),
                        self.ngrams_dates_comparable,
                        self.ngrams_lemmas.clone(),
                        provider,
                    ));
                }
                let primary = self.ngrams_slice.as_ref().expect("prepared N-grams slice");
                let group = self
                    .ngrams_group
                    .filter(|_| name != "query_ngrams_sequences_command");
                let mut all_args;
                let args = if group.is_some_and(|language| language != primary.language) {
                    all_args = args.clone();
                    all_args["query"]["selection"] = value(AnalysisDocumentSelection::default())?;
                    &all_args
                } else {
                    args
                };
                let slices = if let Some(language) = group {
                    if self.ngrams_combined.is_empty() {
                        if primary.language == language {
                            self.ngrams_combined.push(primary.clone());
                        }
                        self.ngrams_combined
                            .extend(self.ngrams_extra.iter().cloned());
                    }
                    self.ngrams_combined.as_slice()
                } else {
                    std::slice::from_ref(primary)
                };
                match name {
                    "query_ngrams_summary_command" => {
                        value(query_ngrams_summary(slices, &argument(args, "query")?))
                    }
                    "query_ngrams_places_command" => {
                        value(query_ngrams_places(slices, &argument(args, "query")?))
                    }
                    "query_ngrams_neighbours_command" => {
                        value(query_ngrams_neighbours(slices, &argument(args, "query")?))
                    }
                    "query_ngrams_forms_command" => {
                        value(query_ngrams_forms(slices, &argument(args, "query")?))
                    }
                    "query_ngrams_lines_command" => value(query_ngrams_lines(
                        slices,
                        &argument(args, "query")?,
                        &tokens,
                    )),
                    "query_ngrams_time_command" => {
                        value(query_ngrams_time(slices, &argument(args, "query")?))
                    }
                    "query_ngrams_sequences_command" => value(
                        self.ngrams_sequence_cache
                            .query(&slices[0], &argument(args, "query")?),
                    ),
                    _ => unreachable!(),
                }
            }
            _ => Err(format!("Command unavailable: {name}")),
        }
    }
}

/// The analysis of a project, which the workspace of the application builds.
#[cfg(feature = "projects")]
impl Workspace {
    pub(crate) fn set_built_analysis(
        &mut self,
        language: ProjectLanguage,
        corpus: AnalysisCorpus,
        documents: Vec<ConcordanceDocument>,
        corpus_version: u64,
    ) {
        self.language = language;
        self.keyness_chance = None;
        self.keyness_work = None;
        self.documents = documents;
        self.corpus_version = Some(corpus_version);
        self.search = ConcordanceSearchContext::default();
        self.collocations = None;
        self.ngrams_sequence_cache.clear();
        self.ngrams_slice = None;
        self.ngrams_combined.clear();
        self.ngrams_extra.clear();
        self.ngrams_group = None;
        self.corpus = Some(corpus);
    }

    pub(crate) fn clear_analysis(&mut self) {
        self.keyness_chance = None;
        self.keyness_work = None;
        self.corpus = None;
        self.documents.clear();
        self.corpus_version = None;
        self.search = ConcordanceSearchContext::default();
        self.collocations = None;
        self.ngrams_sequence_cache.clear();
        self.ngrams_lemmas = None;
        self.ngrams_slice = None;
        self.ngrams_combined.clear();
        self.ngrams_extra.clear();
        self.ngrams_group = None;
    }

    pub(crate) fn analysis_corpus(&self) -> Option<&AnalysisCorpus> {
        self.corpus.as_ref()
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub struct BrowserWorkspace(Workspace);

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl BrowserWorkspace {
    #[wasm_bindgen(constructor)]
    pub fn new(language: &str) -> Result<BrowserWorkspace, JsValue> {
        Workspace::new(language)
            .map(BrowserWorkspace)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn add_text(&mut self, path: &str, text: String) -> Result<(), JsValue> {
        self.0
            .add_text(path, text)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn add_bytes(&mut self, path: &str, bytes: &[u8]) -> Result<usize, JsValue> {
        self.0
            .add_bytes(path, bytes)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn read_text(&self, path: &str) -> Result<String, JsValue> {
        self.0
            .read_text(path)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn load_package(&mut self, bytes: &[u8], expected_sha: &str) -> Result<String, JsValue> {
        self.0
            .load_package(bytes, expected_sha)
            .and_then(|value| serde_json::to_string(&value).map_err(|error| error.to_string()))
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn set_ngram_dates(&mut self, comparable: bool) {
        self.0.set_ngram_dates(comparable);
    }

    pub fn attach_ngram_lemmas(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        self.0
            .attach_ngram_lemmas(bytes)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn add_ngram_package(
        &mut self,
        bytes: &[u8],
        expected_sha: &str,
        lemma_bytes: &[u8],
        has_lemmas: bool,
        expected_texts: usize,
        expected_tokens: usize,
    ) -> Result<String, JsValue> {
        self.0
            .add_ngram_package(
                bytes,
                expected_sha,
                lemma_bytes,
                has_lemmas,
                expected_texts,
                expected_tokens,
            )
            .and_then(|value| serde_json::to_string(&value).map_err(|error| error.to_string()))
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn activate_ngram_group(&mut self, language: &str) -> Result<(), JsValue> {
        self.0
            .activate_ngram_group(language)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn read_ngram_context(&self, corpus_id: &str, query: &str) -> Result<String, JsValue> {
        let query =
            serde_json::from_str(query).map_err(|error| JsValue::from_str(&error.to_string()))?;
        self.0
            .read_ngram_context(corpus_id, query)
            .and_then(|value| serde_json::to_string(&value).map_err(|error| error.to_string()))
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn clear_ngram_packages(&mut self) {
        self.0.clear_ngram_packages();
    }

    pub fn attach_annotation(&mut self, bytes: &[u8]) -> Result<String, JsValue> {
        self.0
            .attach_annotation(bytes)
            .and_then(|value| serde_json::to_string(&value).map_err(|error| error.to_string()))
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn command(
        &mut self,
        name: &str,
        arguments: &str,
        built_at: &str,
    ) -> Result<String, JsValue> {
        let args = serde_json::from_str(arguments)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        self.0
            .command(name, &args, built_at)
            .and_then(|value| serde_json::to_string(&value).map_err(|error| error.to_string()))
            .map_err(|error| JsValue::from_str(&error))
    }
}

/// Export an already computed analysis result without accessing a project.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn write_result_file(request: &str, format: &str) -> Result<Vec<u8>, JsValue> {
    let file =
        serde_json::from_str(request).map_err(|error| JsValue::from_str(&error.to_string()))?;
    corpuswright_core::result_export::write_result(&file, format)
        .map_err(|error| JsValue::from_str(&error))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collocates_follow_the_selected_texts_after_a_cached_answer() {
        let mut workspace = Workspace::new("en").unwrap();
        workspace
            .add_text("a.txt", "red target red".into())
            .unwrap();
        workspace
            .add_text("b.txt", "blue target blue blue target blue".into())
            .unwrap();
        let cleaning = CleaningConfig::default();
        workspace.command("build_analysis_corpus_command",
            &json!({"request": {"corpusVersion": 1, "cleaningConfig": cleaning, "indices": null, "buildSignature": "test"}}), "").unwrap();
        let ask = |workspace: &mut Workspace, all, ids: Vec<usize>| {
            workspace.command("query_concordance_collocations_command",
                &json!({"corpusVersion": 1, "cleaningConfig": cleaning, "query": {
                    "query": "target", "selection": {"allDocuments": all, "ids": ids, "excludedIds": []},
                    "span": 1, "minCooccurrence": 1, "minCollocateFrequency": 1, "limit": 20}}), "").unwrap()
        };
        let all = ask(&mut workspace, true, vec![]);
        assert_eq!(all["fNode"], 3);
        for (id, count, word) in [(0, 1, "red"), (1, 2, "blue")] {
            let selected = ask(&mut workspace, false, vec![id]);
            assert_eq!(selected["fNode"], count);
            assert_eq!(selected["rows"].as_array().unwrap().len(), 1);
            assert_eq!(selected["rows"][0]["surface"], word);
        }
        assert_eq!(ask(&mut workspace, true, vec![]), all);
    }

    #[test]
    fn ngrams_reuses_prepared_slice_and_invalidates_on_new_build() {
        let mut workspace = Workspace::new("en").unwrap();
        workspace
            .add_text("one.txt", "Bring it up. Bring it home.".into())
            .unwrap();
        let cleaning = CleaningConfig::default();
        let selection = json!({"allDocuments": true, "ids": [], "excludedIds": []});
        let build = |workspace: &mut Workspace, version| {
            workspace
                .command(
                    "build_analysis_corpus_command",
                    &json!({"request": {"corpusVersion": version, "cleaningConfig": cleaning, "indices": null, "buildSignature": "test"}}),
                    "2026-12-25T00:00:00Z",
                )
                .unwrap();
        };
        let summary = |workspace: &mut Workspace, version, input| {
            workspace
                .command(
                    "query_ngrams_summary_command",
                    &json!({"corpusVersion": version, "cleaningConfig": cleaning, "query": {"input": input, "selection": selection}}),
                    "",
                )
                .unwrap()
        };
        build(&mut workspace, 1);
        let initial = summary(&mut workspace, 1, "bring");
        let positions = workspace
            .ngrams_slice
            .as_ref()
            .unwrap()
            .doc_of_token
            .clone();
        let _ = summary(&mut workspace, 1, "home");
        assert!(Arc::ptr_eq(
            &positions,
            &workspace.ngrams_slice.as_ref().unwrap().doc_of_token
        ));
        assert_eq!(initial["queries"][0]["stats"]["count"], 2);
        workspace
            .add_text("two.txt", "Bring it here.".into())
            .unwrap();
        assert!(workspace.ngrams_slice.is_none());
        build(&mut workspace, 2);
        let rebuilt = summary(&mut workspace, 2, "bring");
        assert!(!Arc::ptr_eq(
            &positions,
            &workspace.ngrams_slice.as_ref().unwrap().doc_of_token
        ));
        assert_eq!(rebuilt["queries"][0]["stats"]["count"], 3);
    }
}
