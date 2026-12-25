//! Corpus slice abstraction and bounded recurrent-sequence cache for N-grams.

use super::lemmas::{LemmaFamilyIndex, NgramsLemmaMap};
use crate::analysis::AnalysisCorpus;
use crate::analysis::concordance::index::{
    InMemoryIndexStore, IndexStore, SurfaceIndexDocumentInput,
};
use crate::analysis::concordance::{ConcordanceDocument, ConcordanceIndex};
use crate::analysis::shared::StopwordLanguage;
use crate::text::tokenisation::TokenizationConfig;
use std::collections::HashMap;
use std::sync::Arc;

/// Provides the prepared text of a document on demand when building KWIC lines.
pub trait NgramsTextProvider: Send + Sync {
    fn document_text(&self, document_id: usize) -> Option<String>;
}

/// Text metadata needed by N-grams beyond what `InMemoryIndexStore` stores.
#[derive(Debug, Clone)]
pub struct NgramsDocumentMeta {
    pub document_id: usize,
    pub store_index: usize,
    pub global_token_start: u32,
    pub token_count: u32,
    pub source_path: String,
    pub display_name: String,
    pub title: String,
    pub subcorpus: String,
    pub subcorpus_index: Option<usize>,
    pub year: Option<i32>,
}

/// One corpus available to N-grams queries. Multi-corpus queries hold a slice of these.
#[derive(Clone)]
pub struct NgramsCorpusSlice {
    pub id: String,
    pub name: String,
    pub language: StopwordLanguage,
    pub store: Arc<InMemoryIndexStore>,
    pub docs: Vec<NgramsDocumentMeta>,
    pub doc_of_token: Arc<Vec<u32>>,
    pub groups: Vec<String>,
    pub group_tokens: Vec<u64>,
    pub lemmas: Option<Arc<NgramsLemmaMap>>,
    pub lemma_index: Option<Arc<LemmaFamilyIndex>>,
    pub dates_comparable: bool,
    pub texts: Arc<dyn NgramsTextProvider>,
}

impl NgramsCorpusSlice {
    pub fn total_tokens(&self) -> u64 {
        self.store.total_indexed_tokens() as u64
    }

    #[allow(clippy::too_many_arguments)]
    pub fn from_store(
        id: String,
        name: String,
        language: StopwordLanguage,
        store: Arc<InMemoryIndexStore>,
        meta_by_doc_id: &HashMap<usize, (String, Option<String>, Option<i32>)>,
        lemmas: Option<Arc<NgramsLemmaMap>>,
        dates_comparable: bool,
        texts: Arc<dyn NgramsTextProvider>,
    ) -> Self {
        let mut distinct_labels: HashMap<String, usize> = HashMap::new();
        for (_, label, _) in meta_by_doc_id.values() {
            if let Some(name) = label
                && !name.is_empty()
            {
                let next = distinct_labels.len();
                distinct_labels.entry(name.clone()).or_insert(next);
            }
        }
        let has_subcorpora = distinct_labels.len() >= 2;
        let mut groups = Vec::<String>::new();
        let mut group_map = HashMap::<String, usize>::new();
        let mut docs = Vec::with_capacity(store.total_indexed_documents());
        let mut doc_of_token = vec![0u32; store.total_indexed_tokens()];

        for (store_index, doc) in store.indexed_documents().enumerate() {
            let (title, raw_subcorpus, year) = meta_by_doc_id
                .get(&doc.document_id)
                .cloned()
                .unwrap_or_else(|| (file_title(&doc.display_name), None, None));
            let (subcorpus, subcorpus_index) = if has_subcorpora {
                let name = raw_subcorpus
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "Top folder".to_string());
                let idx = match group_map.get(&name) {
                    Some(&idx) => idx,
                    None => {
                        let idx = groups.len();
                        groups.push(name.clone());
                        group_map.insert(name.clone(), idx);
                        idx
                    }
                };
                (name, Some(idx))
            } else {
                (String::new(), None)
            };
            let start = doc.global_token_start as usize;
            let end = start + doc.token_count as usize;
            if end <= doc_of_token.len() {
                doc_of_token[start..end].fill(store_index as u32);
            }
            docs.push(NgramsDocumentMeta {
                document_id: doc.document_id,
                store_index,
                global_token_start: doc.global_token_start,
                token_count: doc.token_count,
                source_path: doc.source_path.clone(),
                display_name: doc.display_name.clone(),
                title,
                subcorpus,
                subcorpus_index,
                year,
            });
        }

        let mut group_tokens = vec![0u64; groups.len()];
        for doc in &docs {
            if let Some(group_idx) = doc.subcorpus_index {
                group_tokens[group_idx] += doc.token_count as u64;
            }
        }

        let lemma_index = lemmas
            .as_ref()
            .map(|map| Arc::new(LemmaFamilyIndex::build(store.normalised_symbols(), map)));

        Self {
            id,
            name,
            language,
            store,
            docs,
            doc_of_token: Arc::new(doc_of_token),
            groups,
            group_tokens,
            lemmas,
            lemma_index,
            dates_comparable,
            texts,
        }
    }

    /// Convenience helper for building a slice from an already-built `AnalysisCorpus` and
    /// `ConcordanceIndex`, deriving subcorpora from `query_document_groups` (or explicit
    /// catalogue labels when provided).
    #[allow(clippy::too_many_arguments)]
    pub fn from_analysis_and_index(
        id: String,
        name: String,
        language: StopwordLanguage,
        corpus: &AnalysisCorpus,
        index: &ConcordanceIndex,
        subcorpus_labels: Option<&HashMap<usize, String>>,
        title_labels: Option<&HashMap<usize, String>>,
        document_dates: Option<&HashMap<usize, Option<i32>>>,
        dates_comparable: bool,
        external_lemmas: Option<Arc<NgramsLemmaMap>>,
        texts: Arc<dyn NgramsTextProvider>,
    ) -> Self {
        let mut group_name_by_doc: HashMap<usize, String> = HashMap::new();
        if let Some(labels) = subcorpus_labels {
            let distinct: std::collections::HashSet<&str> = labels
                .values()
                .map(String::as_str)
                .filter(|s| !s.is_empty())
                .collect();
            if distinct.len() >= 2 {
                for (&doc_id, label) in labels {
                    group_name_by_doc.insert(doc_id, label.clone());
                }
            }
        } else {
            for group in crate::analysis::query_document_groups(corpus) {
                let label = group.name.unwrap_or_else(|| "Top folder".to_string());
                for doc_id in group.document_ids {
                    group_name_by_doc.insert(doc_id, label.clone());
                }
            }
        }

        let mut meta = HashMap::new();
        for summary in corpus.document_summaries() {
            let title = title_labels
                .and_then(|map| map.get(&summary.id).cloned())
                .filter(|t| !t.is_empty())
                .unwrap_or_else(|| file_title(&summary.relative_path));
            let subcorpus = group_name_by_doc.get(&summary.id).cloned();
            let year = document_dates
                .and_then(|map| map.get(&summary.id).copied())
                .flatten();
            meta.insert(summary.id, (title, subcorpus, year));
        }
        let lemmas =
            external_lemmas.or_else(|| NgramsLemmaMap::from_analysis_corpus(corpus).map(Arc::new));
        Self::from_store(
            id,
            name,
            language,
            index.store_arc(),
            &meta,
            lemmas,
            dates_comparable,
            texts,
        )
    }

    /// Builds a slice directly from `ConcordanceDocument`s without creating an `AnalysisCorpus`.
    #[allow(clippy::too_many_arguments)]
    pub fn from_documents(
        id: String,
        name: String,
        language: StopwordLanguage,
        documents: &[ConcordanceDocument],
        meta_by_doc_id: &HashMap<usize, (String, Option<String>, Option<i32>)>,
        lemmas: Option<Arc<NgramsLemmaMap>>,
        dates_comparable: bool,
        tokenization: &TokenizationConfig,
    ) -> Result<Self, String> {
        let lang_code = match language {
            StopwordLanguage::English => "en",
            StopwordLanguage::French => "fr",
            StopwordLanguage::Portuguese => "pt",
        };
        let mut builder = crate::analysis::concordance::index::SurfaceIndexBuilder::new(
            *tokenization,
            crate::analysis::concordance::index::SurfaceIndexResourceLimits::default(),
        );
        let mut sorted: Vec<&ConcordanceDocument> = documents.iter().collect();
        sorted.sort_by_key(|doc| doc.document_index);
        let mut text_map = HashMap::with_capacity(sorted.len());
        for doc in sorted {
            builder
                .add_document_with_language(
                    &SurfaceIndexDocumentInput {
                        document_id: doc.document_index,
                        source_path: doc.source_path.clone(),
                        display_name: doc.display_name.clone(),
                        prepared_text: &doc.text,
                    },
                    Some(lang_code),
                )
                .map_err(|error| error.to_string())?;
            text_map.insert(doc.document_index, doc.text.clone());
        }
        let (store, _) = builder.finish().map_err(|error| error.to_string())?;
        let provider: Arc<dyn NgramsTextProvider> = Arc::new(MapTextProvider(text_map));
        Ok(Self::from_store(
            id,
            name,
            language,
            Arc::new(store),
            meta_by_doc_id,
            lemmas,
            dates_comparable,
            provider,
        ))
    }

    /// Parses a four-digit year from a credit date string (for example `"1961"`, `"1899-03-14"`).
    pub fn parse_year(raw: &str) -> Option<i32> {
        let bytes = raw.as_bytes();
        for window in bytes.windows(4) {
            if window.iter().all(u8::is_ascii_digit)
                && let Ok(text) = std::str::from_utf8(window)
                && let Ok(year) = text.parse::<i32>()
                && (1000..=2100).contains(&year)
            {
                return Some(year);
            }
        }
        None
    }
}

struct MapTextProvider(HashMap<usize, String>);

impl NgramsTextProvider for MapTextProvider {
    fn document_text(&self, document_id: usize) -> Option<String> {
        self.0.get(&document_id).cloned()
    }
}

/// Simple text provider backed by a shared slice of `ConcordanceDocument`s.
pub struct VecDocumentTextProvider(pub Arc<Vec<ConcordanceDocument>>);

impl NgramsTextProvider for VecDocumentTextProvider {
    fn document_text(&self, document_id: usize) -> Option<String> {
        self.0
            .iter()
            .find(|doc| doc.document_index == document_id)
            .map(|doc| doc.text.clone())
    }
}

fn file_title(path: &str) -> String {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    name.strip_suffix(".txt")
        .or_else(|| name.strip_suffix(".md"))
        .unwrap_or(name)
        .to_string()
}
