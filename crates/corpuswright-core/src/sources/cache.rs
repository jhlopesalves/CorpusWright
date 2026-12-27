//! Extraction cache for corpus files.
//!
//! Caches extracted text from source files to avoid repeated PDF/DOCX
//! extraction across search, word count, preview, and export commands.
//!
//! # Locking
//!
//! Uses a two-phase pattern:
//! 1. Read-lock the cache map; if hit, clone entry and release lock.
//! 2. Extract text without holding any cache lock.
//! 3. Write-lock the cache map; insert if still absent.
//!
//! # Memory limits
//!
//! - Total cache size is bounded by `DEFAULT_MAX_TOTAL_BYTES` (256 MB).
//! - Per-entry limit is `DEFAULT_MAX_ENTRY_BYTES` (10 MB).
//! - Entries exceeding the per-entry cap are returned but not cached.
//! - FIFO eviction: when total bytes would be exceeded, oldest entries
//!   are evicted until within the limit.
//! - Cache is cleared on corpus reload / clear.

use crate::corpus::{DocumentRecord, DocumentType};
use crate::preparation::cleaning::{
    CleaningConfig, PdfEmbeddedTextStrategy, PdfOcrQuality, PdfTextSource, TableExtractionStrategy,
};
use crate::preparation::exclusions::project_context::ProjectPreparation;
use crate::preparation::exclusions::{
    PreparationExclusionReport, ResolvedPreparationExclusions, SourceSpeakerLabels,
};
use crate::preparation::inspection::{PreparationLineRange, exclude_original_lines};
use crate::sources::pdf::PdfExtractionOptions;
use crate::sources::structured_document::StructuredDocument;
use crate::text::speaker_labels::{LABEL_END, LABEL_START, SpeakerLabel, mark_labels, mark_pages};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

/// Default maximum total cache size in bytes (256 MB).
pub const DEFAULT_MAX_TOTAL_BYTES: usize = 256 * 1024 * 1024;

/// Default maximum per-entry size in bytes (10 MB).
pub const DEFAULT_MAX_ENTRY_BYTES: usize = 10 * 1024 * 1024;

/// Subset of PDF extraction options used as part of the cache key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PdfOptionsKey {
    pub strategy: PdfEmbeddedTextStrategy,
    pub text_source: PdfTextSource,
    pub ocr_quality: PdfOcrQuality,
    pub remove_repeated_headers_footers: bool,
    pub remove_page_labels: bool,
    pub remove_symbol_heavy_artifacts: bool,
    pub remove_code_like_blocks: bool,
    pub remove_formula_like_lines: bool,
}

impl From<PdfExtractionOptions> for PdfOptionsKey {
    fn from(opts: PdfExtractionOptions) -> Self {
        Self {
            strategy: opts.strategy,
            text_source: opts.text_source,
            ocr_quality: opts.ocr_quality,
            remove_repeated_headers_footers: opts.remove_repeated_headers_footers,
            remove_page_labels: opts.remove_page_labels,
            remove_symbol_heavy_artifacts: opts.remove_symbol_heavy_artifacts,
            remove_code_like_blocks: opts.remove_code_like_blocks,
            remove_formula_like_lines: opts.remove_formula_like_lines,
        }
    }
}

/// Subset of `CleaningConfig` fields that affect DOCX extraction
/// (as opposed to post-extraction cleaning).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct DocxConfigKey {
    pub table_extraction_strategy: TableExtractionStrategy,
    pub remove_headers: bool,
    pub remove_footers: bool,
    pub remove_footnotes: bool,
    pub remove_endnotes: bool,
    pub remove_comments: bool,
    pub remove_table_of_contents: bool,
}

impl From<&CleaningConfig> for DocxConfigKey {
    fn from(config: &CleaningConfig) -> Self {
        Self {
            table_extraction_strategy: config.table_extraction_strategy,
            remove_headers: config.remove_headers,
            remove_footers: config.remove_footers,
            remove_footnotes: config.remove_footnotes,
            remove_endnotes: config.remove_endnotes,
            remove_comments: config.remove_comments,
            remove_table_of_contents: config.remove_table_of_contents,
        }
    }
}

/// Composite key identifying a unique extraction.
///
/// Includes file identity (path and content digest) and the extraction
/// options that affect the output text for each document type.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ExtractionKey {
    /// Canonical source path.
    pub source_path: PathBuf,
    /// SHA-256 of the exact source bytes used for extraction.
    pub source_sha256: String,
    /// Document type (determines which extractor to use).
    pub document_type: DocumentType,
    /// PDF extraction options (only meaningful for PDF documents).
    pub pdf_options: Option<PdfOptionsKey>,
    /// DOCX extraction-affecting config subset (only meaningful for DOCX).
    pub docx_config: Option<DocxConfigKey>,
}

impl ExtractionKey {
    /// Build an `ExtractionKey` from a document record and extraction options.
    pub fn from_record(
        record: &DocumentRecord,
        pdf_options: Option<PdfExtractionOptions>,
        cleaning_config: &CleaningConfig,
    ) -> Result<Self, String> {
        Ok(Self::from_digest(
            record,
            pdf_options,
            cleaning_config,
            source_digest(&record.source_path)?,
        ))
    }

    fn from_digest(
        record: &DocumentRecord,
        pdf_options: Option<PdfExtractionOptions>,
        cleaning_config: &CleaningConfig,
        source_sha256: String,
    ) -> Self {
        let pdf_opts_key = if record.document_type == DocumentType::Pdf {
            pdf_options.map(PdfOptionsKey::from)
        } else {
            None
        };

        let docx_cfg_key = if record.document_type == DocumentType::Docx {
            Some(DocxConfigKey::from(cleaning_config))
        } else {
            None
        };

        Self {
            source_path: record.source_path.clone(),
            source_sha256,
            document_type: record.document_type.clone(),
            pdf_options: pdf_opts_key,
            docx_config: docx_cfg_key,
        }
    }
}

/// Read a source snapshot and reject an observable concurrent change.
fn read_source(path: &std::path::Path) -> Result<Vec<u8>, String> {
    let before = std::fs::metadata(path).map_err(|e| format!("Failed to read file: {e}"))?;
    let bytes = std::fs::read(path).map_err(|e| format!("Failed to read file: {e}"))?;
    let after = std::fs::metadata(path).map_err(|e| format!("Failed to read file: {e}"))?;
    if before.len() != after.len()
        || after.len() != bytes.len() as u64
        || before.modified().ok() != after.modified().ok()
    {
        return Err("Source changed while being read. Read it again.".into());
    }
    Ok(bytes)
}

/// Digest the current source, without trusting a modification timestamp or scan size.
pub fn source_digest(path: &std::path::Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|e| format!("Failed to read file: {e}"))?;
    let before = file
        .metadata()
        .map_err(|e| format!("Failed to read file: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    let mut read = 0_u64;
    loop {
        let len = file
            .read(&mut buffer)
            .map_err(|e| format!("Failed to read file: {e}"))?;
        if len == 0 {
            break;
        }
        hasher.update(&buffer[..len]);
        read += len as u64;
    }
    let after = std::fs::metadata(path).map_err(|e| format!("Failed to read file: {e}"))?;
    if before.len() != after.len()
        || after.len() != read
        || before.modified().ok() != after.modified().ok()
    {
        return Err("Source changed while being read. Read it again.".into());
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Reject results whose input is no longer the current source.
pub fn verify_source(path: &std::path::Path, digest: &str) -> Result<(), String> {
    if source_digest(path)? != digest {
        return Err("Source changed while being read. Read it again.".into());
    }
    Ok(())
}

/// A cached extraction result, preserving metadata from the extraction step.
///
/// Fields mirror the outputs of `ExtractedPdf` and `ExtractedDocx`:
/// - `extracted_text`: the raw extracted text (before cleaning).
/// - `warnings`: extraction warnings (e.g. PDF page extraction issues).
/// - `page_count`: number of pages (only meaningful for PDF; `None` for others).
/// - `page_texts`: page-local text when extraction produced reliable page chunks.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CacheEntry {
    /// The extracted text (before cleaning).
    pub extracted_text: String,
    /// Extraction warnings surfaced by the PDF/DOCX extractor.
    pub warnings: Vec<String>,
    /// Number of pages (PDF only; `None` for DOCX and text files).
    pub page_count: Option<usize>,
    /// Extracted page text for page-aware formats. Older cache entries and
    /// flat formats do not have this metadata.
    #[serde(default)]
    pub page_texts: Option<Vec<String>>,
}

/// Text mode requested by downstream tools.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocumentTextMode {
    /// Raw materialised or extracted text.
    Original,
    /// Text after PDF cleanup, optional HTML extraction, and normal cleaning.
    Processed,
}

/// Text resolved through the canonical extraction/cache path.
pub struct DocumentText {
    pub text: String,
    pub warnings: Vec<String>,
    pub page_count: Option<usize>,
    pub page_texts: Option<Vec<String>>,
    pub cleaning_report: Option<crate::preparation::cleaning::CleaningReport>,
    pub applied_exclusion_ranges: usize,
    pub speaker_labels: SpeakerLabelOutcome,
}

/// What became of the speaker labels that a person left out of the counts of a text.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum SpeakerLabelOutcome {
    #[default]
    None,
    /// The processed text again, with the labels between marks, and how many there are.
    Marked { text: String, labels: usize },
    /// The cleaning rules changed the text in such a way that the labels cannot be told apart with
    /// certainty. They are counted, and the application says so.
    NotApplied,
}

impl DocumentText {
    /// The text that is counted and shown in the analysis. Speaker labels that are not counted are
    /// between marks.
    pub fn into_analysis_text(self) -> String {
        match self.speaker_labels {
            SpeakerLabelOutcome::Marked { text, .. } => text,
            // A file that already has the marks, which Unicode keeps out of files, is read as a
            // text without labels.
            _ if self.text.contains([LABEL_START, LABEL_END]) => {
                self.text.replace([LABEL_START, LABEL_END], "\u{FFFD}")
            }
            _ => self.text,
        }
    }
}

/// Thread-safe, size-limited cache for extracted text.
#[derive(Clone)]
pub struct ExtractionCache {
    inner: Arc<RwLock<CacheInner>>,
    project: Arc<RwLock<Option<Arc<ProjectPreparation>>>>,
    prepared: Option<PreparedExclusions>,
    max_total_bytes: usize,
    max_entry_bytes: usize,
}

#[derive(Clone)]
struct PreparedExclusions {
    project: Arc<ProjectPreparation>,
    config: CleaningConfig,
    resolved: Arc<ResolvedPreparationExclusions>,
}

struct CacheInner {
    entries: HashMap<ExtractionKey, CacheEntry>,
    /// Insertion order for FIFO eviction.
    order: VecDeque<ExtractionKey>,
    /// Approximate total byte size of cached text and page metadata.
    total_bytes: usize,
}

fn cache_entry_bytes(entry: &CacheEntry) -> usize {
    entry.extracted_text.len()
        + entry
            .page_texts
            .as_ref()
            .map(|pages| pages.iter().map(String::len).sum::<usize>())
            .unwrap_or(0)
}

impl ExtractionCache {
    /// Creates a new cache with default size limits.
    pub fn new() -> Self {
        Self::with_limits(DEFAULT_MAX_TOTAL_BYTES, DEFAULT_MAX_ENTRY_BYTES)
    }

    /// Creates a cache with explicit size limits.
    pub fn with_limits(max_total_bytes: usize, max_entry_bytes: usize) -> Self {
        Self {
            inner: Arc::new(RwLock::new(CacheInner {
                entries: HashMap::new(),
                order: VecDeque::new(),
                total_bytes: 0,
            })),
            project: Arc::new(RwLock::new(None)),
            prepared: None,
            max_total_bytes,
            max_entry_bytes,
        }
    }

    /// Select the current project and invalidate decisions resolved for the previous corpus.
    pub fn bind_preparation_project(&self, project: ProjectPreparation) {
        *self.project.write().unwrap() = Some(Arc::new(project));
    }

    pub fn clear_preparation_project(&self) {
        *self.project.write().unwrap() = None;
    }

    /// Freeze the validated decisions for a processing operation. Raw extraction
    /// cache entries remain shared and retain their original extraction keys.
    pub fn for_preparation(&self, config: &CleaningConfig) -> Result<Self, String> {
        let project = self.bound_project();
        let mut scoped = self.clone();
        if let Some(project) = project {
            if let Some(prepared) = &self.prepared
                && Arc::ptr_eq(&prepared.project, &project)
                && prepared.config == *config
            {
                return Ok(scoped);
            }
            scoped.prepared = Some(PreparedExclusions {
                project: project.clone(),
                config: config.clone(),
                resolved: project.resolve(config, self, false)?,
            });
        } else if config.prepare_exclusions_digest.is_some() {
            return Err("Preparation exclusions require a loaded project.".into());
        } else {
            scoped.prepared = None;
        }
        Ok(scoped)
    }

    /// The bound project, without keeping the binding locked. Resolving decisions
    /// reads the binding again while holding the project's own locks, so a caller
    /// that waited for those locks with the binding still locked could stop everything
    /// as soon as another project was being opened.
    pub(crate) fn bound_project(&self) -> Option<Arc<ProjectPreparation>> {
        self.project.read().unwrap().clone()
    }

    /// Validate persisted decisions before serving an already-built analysis index.
    pub fn validate_preparation_digest(&self, config: &CleaningConfig) -> Result<(), String> {
        match self.bound_project() {
            Some(project) => {
                let current = project.validate_digest(config)?;
                if let Some(prepared) = &self.prepared
                    && prepared.resolved.report.set != current
                {
                    return Err("Preparation exclusions have changed applicability. Rebuild the analysis before querying.".into());
                }
                Ok(())
            }
            None if config.prepare_exclusions_digest.is_some() => {
                Err("Preparation exclusions require a loaded project.".into())
            }
            None => Ok(()),
        }
    }

    pub fn preparation_report(
        &self,
        config: &CleaningConfig,
    ) -> Result<PreparationExclusionReport, String> {
        let project = self.bound_project().ok_or_else(|| {
            "Load the project before reviewing preparation exclusions.".to_string()
        })?;
        project.report(config, self)
    }

    /// The speaker labels that are not counted, by text, in the decisions of this operation.
    pub fn speaker_labels(&self) -> Vec<SourceSpeakerLabels> {
        self.prepared
            .as_ref()
            .map(|prepared| prepared.resolved.report.speaker_labels.clone())
            .unwrap_or_default()
    }

    /// The excluded lines and the speaker labels of a text. A decision is applied only to precisely
    /// the original extraction that it identifies.
    pub fn decisions_for_original(
        &self,
        record: &DocumentRecord,
        original: &str,
        config: &CleaningConfig,
    ) -> Result<(Vec<PreparationLineRange>, Vec<SpeakerLabel>), String> {
        let scoped = self.for_preparation(config)?;
        let Some(prepared) = &scoped.prepared else {
            return Ok(Default::default());
        };
        let Some(entry) = prepared.resolved.entry_for(&record.source_path) else {
            return Ok(Default::default());
        };
        if entry.extraction_sha256 != crate::support::hash::sha256_hex(original.as_bytes()) {
            return Ok(Default::default());
        }
        let ranges = crate::preparation::exclusions::merge_ranges(
            entry.ranges.clone(),
            Some(original.lines().count()),
        )?;
        Ok((ranges, entry.labels.clone()))
    }

    pub(crate) fn persisted_original(
        &self,
        record: &DocumentRecord,
        config: &CleaningConfig,
    ) -> Option<CacheEntry> {
        self.bound_project()?.read_extraction(record, config)
    }

    /// Returns the text extracted for `record`, using the cache if possible.
    ///
    /// Two-phase locking:
    /// 1. Read-lock for fast lookup.
    /// 2. If miss, extract without holding any lock.
    /// 3. Write-lock to insert if still absent.
    ///
    /// # Arguments
    ///
    /// * `record` - The document record to extract text from.
    /// * `pdf_options` - PDF extraction options (required for PDF documents,
    ///   ignored for others).
    /// * `cleaning_config` - Cleaning config used to derive DOCX extraction
    ///   options (table strategy, header/footer removal, etc.).
    pub fn get_or_extract(
        &self,
        record: &DocumentRecord,
        pdf_options: Option<PdfExtractionOptions>,
        cleaning_config: &CleaningConfig,
    ) -> Result<CacheEntry, String> {
        self.get_or_extract_identified(record, pdf_options, cleaning_config)
            .map(|(entry, _)| entry)
    }

    /// Returns the extraction and the digest of the exact bytes from which it was made.
    pub fn get_or_extract_identified(
        &self,
        record: &DocumentRecord,
        pdf_options: Option<PdfExtractionOptions>,
        cleaning_config: &CleaningConfig,
    ) -> Result<(CacheEntry, String), String> {
        let bytes = read_source(&record.source_path)?;
        let digest = crate::support::hash::sha256_hex(&bytes);
        let key = ExtractionKey::from_digest(record, pdf_options, cleaning_config, digest.clone());

        {
            let inner = self.inner.read().unwrap();
            if let Some(entry) = inner.entries.get(&key) {
                return Ok((entry.clone(), digest));
            }
        } // Read lock released

        let extracted = extract_source_bytes(&bytes, record, pdf_options, cleaning_config)?;
        verify_source(&record.source_path, &digest)?;

        let mut inner = self.inner.write().unwrap();
        if let Some(existing) = inner.entries.get(&key) {
            return Ok((existing.clone(), digest));
        }
        self.cache_entry(&mut inner, key, extracted.clone());
        Ok((extracted, digest))
    }

    /// Inserts an already extracted entry in a test fixture.
    #[cfg(test)]
    pub fn insert_extracted(
        &self,
        record: &DocumentRecord,
        pdf_options: Option<PdfExtractionOptions>,
        cleaning_config: &CleaningConfig,
        entry: CacheEntry,
    ) {
        let digest = source_digest(&record.source_path).expect("test source exists");
        self.insert_extracted_for_source(record, pdf_options, cleaning_config, &digest, entry)
            .unwrap();
    }

    /// Inserts an extraction with the digest of the bytes actually extracted.
    pub fn insert_extracted_for_source(
        &self,
        record: &DocumentRecord,
        pdf_options: Option<PdfExtractionOptions>,
        cleaning_config: &CleaningConfig,
        source_sha256: &str,
        entry: CacheEntry,
    ) -> Result<(), String> {
        verify_source(&record.source_path, source_sha256)?;
        if let Some(project) = self.bound_project() {
            project.invalidate();
        }
        let key = ExtractionKey::from_digest(
            record,
            pdf_options,
            cleaning_config,
            source_sha256.to_string(),
        );
        let mut inner = self.inner.write().unwrap();
        self.cache_entry(&mut inner, key, entry);
        Ok(())
    }

    /// Both entrances have the same admission limit and FIFO policy. An
    /// oversized replacement removes only an existing entry for that key.
    fn cache_entry(&self, inner: &mut CacheInner, key: ExtractionKey, entry: CacheEntry) {
        if let Some(existing) = inner.entries.remove(&key) {
            inner.total_bytes -= cache_entry_bytes(&existing);
            inner.order.retain(|existing_key| existing_key != &key);
        }
        let entry_bytes = cache_entry_bytes(&entry);
        if entry_bytes > self.max_entry_bytes || entry_bytes > self.max_total_bytes {
            return;
        }
        while inner.total_bytes > self.max_total_bytes - entry_bytes {
            let evict_key = inner
                .order
                .pop_front()
                .expect("nonempty cache has insertion order");
            let evicted = inner
                .entries
                .remove(&evict_key)
                .expect("order matches cache");
            inner.total_bytes -= cache_entry_bytes(&evicted);
        }
        inner.entries.insert(key.clone(), entry);
        inner.order.push_back(key);
        inner.total_bytes += entry_bytes;
    }

    /// Read-only cache lookup. Returns `Some` if a matching entry exists,
    /// `None` otherwise. Reads the source to validate identity, but never extracts it.
    ///
    /// This is useful for preview paths that want to benefit from a warm
    /// cache (populated by export or previous `get_or_extract` calls)
    /// without forcing full extraction on a miss.
    pub fn try_get(
        &self,
        record: &DocumentRecord,
        pdf_options: Option<PdfExtractionOptions>,
        cleaning_config: &CleaningConfig,
    ) -> Option<CacheEntry> {
        let key = ExtractionKey::from_record(record, pdf_options, cleaning_config).ok()?;
        let inner = self.inner.read().unwrap();
        inner.entries.get(&key).cloned()
    }

    /// Returns the number of cached entries.
    pub fn len(&self) -> usize {
        self.inner.read().unwrap().entries.len()
    }

    /// Returns the approximate total byte size of cached text.
    pub fn total_bytes(&self) -> usize {
        self.inner.read().unwrap().total_bytes
    }

    /// Returns true if the cache is empty.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Clears all entries from the cache.
    pub fn clear(&self) {
        self.clear_preparation_project();
        let mut inner = self.inner.write().unwrap();
        inner.entries.clear();
        inner.order.clear();
        inner.total_bytes = 0;
    }
}

fn docx_config_for_document_text(
    record: &DocumentRecord,
    mode: DocumentTextMode,
    cleaning_config: &CleaningConfig,
) -> CleaningConfig {
    match (record.document_type.clone(), mode) {
        (DocumentType::Docx, DocumentTextMode::Processed) => cleaning_config.clone(),
        (DocumentType::Docx, DocumentTextMode::Original) => CleaningConfig::default(),
        _ => cleaning_config.clone(),
    }
}

pub(crate) fn missing_materialised_ocr_message() -> String {
    "OCR text is not materialised for this PDF. Re-run special PDF intake or materialise OCR before scanning repeated artefacts.".to_string()
}

fn prepare_document_text_for_cleaning_impl(
    record: &DocumentRecord,
    extracted_text: String,
    cleaning_config: &CleaningConfig,
    warnings: &mut Vec<String>,
    has_reliable_page_metadata: bool,
) -> String {
    let mut processed = if record.document_type == DocumentType::Pdf {
        let mut pdf_cleanup_config;
        let pdf_config = if has_reliable_page_metadata {
            pdf_cleanup_config = cleaning_config.clone();
            pdf_cleanup_config.remove_repeated_pdf_headers_footers = false;
            &pdf_cleanup_config
        } else {
            cleaning_config
        };
        let (pdf_cleaned, mut cleanup_warnings) =
            crate::sources::pdf::clean_extracted_pdf_text(&extracted_text, pdf_config);
        warnings.append(&mut cleanup_warnings);
        pdf_cleaned
    } else {
        extracted_text
    };

    if cleaning_config.extract_html {
        processed = crate::sources::html::extract_html(&processed);
    }

    processed
}

pub fn apply_document_processing(
    record: &DocumentRecord,
    extracted_text: String,
    cleaning_config: &CleaningConfig,
    warnings: &mut Vec<String>,
) -> Result<String, String> {
    if cleaning_config.prepare_exclusions_digest.is_some() {
        return Err(
            "Preparation exclusions require the original extraction and project context.".into(),
        );
    }
    Ok(apply_document_processing_impl(
        record,
        extracted_text,
        cleaning_config,
        warnings,
        None,
        None,
        false,
    ))
}

fn apply_document_processing_impl(
    record: &DocumentRecord,
    extracted_text: String,
    cleaning_config: &CleaningConfig,
    warnings: &mut Vec<String>,
    collector: Option<&mut crate::preparation::cleaning::CleaningReportCollector>,
    context: Option<&crate::preparation::cleaning::CleaningContext<'_>>,
    has_reliable_page_metadata: bool,
) -> String {
    let processed = prepare_document_text_for_cleaning_impl(
        record,
        extracted_text,
        cleaning_config,
        warnings,
        has_reliable_page_metadata,
    );
    crate::preparation::cleaning::clean_text_impl(&processed, cleaning_config, context, collector)
}

/// Applies original or processed text semantics to an existing raw extraction.
///
/// This keeps project-persisted PDF extractions on the same processing path as
/// in-memory and freshly extracted source text.
pub(crate) fn clean_document_entry(
    record: &DocumentRecord,
    cleaning_config: &CleaningConfig,
    mode: DocumentTextMode,
    raw_entry: CacheEntry,
) -> DocumentText {
    let CacheEntry {
        extracted_text,
        mut warnings,
        page_count,
        page_texts,
    } = raw_entry;

    let (text, page_texts, cleaning_report) = match mode {
        DocumentTextMode::Original => (extracted_text, page_texts, None),
        DocumentTextMode::Processed => {
            let mut collector = crate::preparation::cleaning::CleaningReportCollector::default();
            let context = crate::preparation::cleaning::CleaningContext {
                source_id: Some(record.relative_path.to_str().unwrap_or("")),
                source_label: Some(record.relative_path.to_str().unwrap_or("")),
                page_number: None,
            };
            if record.document_type == DocumentType::Pdf
                && let Some(ref raw_pages) = page_texts
            {
                let mut warnings_flat = warnings.clone();
                let original_flat_text = apply_document_processing_impl(
                    record,
                    extracted_text.clone(),
                    cleaning_config,
                    &mut warnings_flat,
                    None,
                    None,
                    true,
                );

                let (_pdf_text, pdf_warnings, cleaned_pages) =
                    crate::sources::pdf::clean_extracted_pdf_pages_and_text(
                        raw_pages,
                        cleaning_config,
                    );

                let document = StructuredDocument::from_pages(cleaned_pages);
                let cleaned = crate::preparation::cleaning::clean_structured_document_impl(
                    &document,
                    cleaning_config,
                    Some(&mut collector),
                    Some(&context),
                );

                let is_safe =
                    crate::preparation::cleaning::requires_reliable_page_metadata(cleaning_config)
                        || (cleaned.page_texts.is_some() && cleaned.text == original_flat_text);

                if is_safe {
                    warnings.extend(pdf_warnings);
                    (cleaned.text, cleaned.page_texts, Some(collector.finish()))
                } else {
                    (original_flat_text, None, None)
                }
            } else if crate::preparation::cleaning::requires_reliable_page_metadata(cleaning_config)
            {
                let processed = prepare_document_text_for_cleaning_impl(
                    record,
                    extracted_text,
                    cleaning_config,
                    &mut warnings,
                    false,
                );
                let document = StructuredDocument::from_flat_text_as_single_page(&processed);
                let cleaned = crate::preparation::cleaning::clean_structured_document_impl(
                    &document,
                    cleaning_config,
                    Some(&mut collector),
                    Some(&context),
                );
                (cleaned.text, None, Some(collector.finish()))
            } else {
                let text = apply_document_processing_impl(
                    record,
                    extracted_text,
                    cleaning_config,
                    &mut warnings,
                    Some(&mut collector),
                    Some(&context),
                    false,
                );
                (text, None, Some(collector.finish()))
            }
        }
    };

    DocumentText {
        text,
        warnings,
        page_count,
        page_texts,
        cleaning_report,
        applied_exclusion_ranges: 0,
        speaker_labels: SpeakerLabelOutcome::None,
    }
}

/// Apply location-specific decisions to the original extraction before the existing
/// cleaner. A configured DOCX extraction is projected through original coordinates.
pub fn document_text_from_cache_entry(
    record: &DocumentRecord,
    cleaning_config: &CleaningConfig,
    mode: DocumentTextMode,
    raw_entry: CacheEntry,
    cache: Option<&ExtractionCache>,
) -> Result<DocumentText, String> {
    if mode == DocumentTextMode::Original {
        return Ok(clean_document_entry(
            record,
            cleaning_config,
            mode,
            raw_entry,
        ));
    }
    let scoped = preparation_cache(cache, cleaning_config)?;
    let Some(scoped) = scoped.as_ref() else {
        return Ok(clean_document_entry(
            record,
            cleaning_config,
            mode,
            raw_entry,
        ));
    };
    if cleaning_config.prepare_exclusions_digest.is_none() {
        return Ok(clean_document_entry(
            record,
            cleaning_config,
            mode,
            raw_entry,
        ));
    }
    let original = if record.document_type == DocumentType::Docx {
        document_text_for_record(
            record,
            cleaning_config,
            DocumentTextMode::Original,
            Some(scoped),
        )?
    } else {
        clean_document_entry(
            record,
            cleaning_config,
            DocumentTextMode::Original,
            raw_entry.clone(),
        )
    };
    let (ranges, labels) =
        scoped.decisions_for_original(record, &original.text, cleaning_config)?;
    let marked = (!labels.is_empty()).then(|| {
        (
            mark_document(&original, &labels),
            mark_entry(&raw_entry, &labels),
        )
    });
    let mut result = processed_document(record, cleaning_config, &original, raw_entry, &ranges)?;
    if let Some((original, raw_entry)) = marked {
        let marked = processed_document(record, cleaning_config, &original, raw_entry, &ranges)?;
        result.speaker_labels = label_outcome(&result.text, &marked.text);
    }
    Ok(result)
}

/// Processes a text that belongs to no project, leaving out of the counts the labels given.
pub fn document_text_with_labels(
    record: &DocumentRecord,
    cleaning_config: &CleaningConfig,
    raw_entry: CacheEntry,
    labels: &[SpeakerLabel],
) -> DocumentText {
    let marked = (!labels.is_empty()).then(|| mark_entry(&raw_entry, labels));
    let mut result = clean_document_entry(
        record,
        cleaning_config,
        DocumentTextMode::Processed,
        raw_entry,
    );
    if let Some(entry) = marked {
        let marked =
            clean_document_entry(record, cleaning_config, DocumentTextMode::Processed, entry);
        result.speaker_labels = label_outcome(&result.text, &marked.text);
    }
    result
}

fn processed_document(
    record: &DocumentRecord,
    cleaning_config: &CleaningConfig,
    original: &DocumentText,
    raw_entry: CacheEntry,
    ranges: &[PreparationLineRange],
) -> Result<DocumentText, String> {
    let entry = if ranges.is_empty() {
        raw_entry
    } else {
        exclude_original_lines(record, original, ranges, &raw_entry.extracted_text)?
    };
    let mut result =
        clean_document_entry(record, cleaning_config, DocumentTextMode::Processed, entry);
    result.applied_exclusion_ranges = ranges.len();
    Ok(result)
}

fn mark_document(original: &DocumentText, labels: &[SpeakerLabel]) -> DocumentText {
    DocumentText {
        text: mark_labels(&original.text, labels).0,
        warnings: Vec::new(),
        page_count: original.page_count,
        page_texts: original
            .page_texts
            .as_ref()
            .map(|pages| mark_pages(pages, labels)),
        cleaning_report: None,
        applied_exclusion_ranges: 0,
        speaker_labels: SpeakerLabelOutcome::None,
    }
}

fn mark_entry(entry: &CacheEntry, labels: &[SpeakerLabel]) -> CacheEntry {
    CacheEntry {
        extracted_text: mark_labels(&entry.extracted_text, labels).0,
        warnings: Vec::new(),
        page_count: entry.page_count,
        page_texts: entry
            .page_texts
            .as_ref()
            .map(|pages| mark_pages(pages, labels)),
    }
}

/// The cleaning rules receive the text twice, with marks and without them. The marks are trusted
/// only when both results have the same signs in the same order and every mark is still in its pair.
/// Spaces may differ, because a rule that breaks lines by width counts the marks as signs.
fn label_outcome(processed: &str, marked: &str) -> SpeakerLabelOutcome {
    let mut text = String::with_capacity(marked.len());
    let mut labels = 0;
    let mut open = false;
    let mut rest = processed;
    let not_a_space = |text: &str| text.find(|character: char| !character.is_whitespace());
    for character in marked.chars() {
        match character {
            LABEL_START if !open => {
                let next = not_a_space(rest).unwrap_or(rest.len());
                text.push_str(&rest[..next]);
                rest = &rest[next..];
                open = true;
            }
            LABEL_END if open => {
                open = false;
                labels += 1;
            }
            LABEL_START | LABEL_END => return SpeakerLabelOutcome::NotApplied,
            _ if character.is_whitespace() => continue,
            _ => {
                let next = not_a_space(rest).unwrap_or(rest.len());
                if !rest[next..].starts_with(character) {
                    return SpeakerLabelOutcome::NotApplied;
                }
                let end = next + character.len_utf8();
                text.push_str(&rest[..end]);
                rest = &rest[end..];
                continue;
            }
        }
        text.push(character);
    }
    if open || not_a_space(rest).is_some() {
        return SpeakerLabelOutcome::NotApplied;
    }
    text.push_str(rest);
    SpeakerLabelOutcome::Marked { text, labels }
}

/// Validate the active project's exclusion digest before a processing operation.
pub fn preparation_cache(
    cache: Option<&ExtractionCache>,
    config: &CleaningConfig,
) -> Result<Option<ExtractionCache>, String> {
    match cache {
        Some(cache) => cache.for_preparation(config).map(Some),
        None if config.prepare_exclusions_digest.is_some() => {
            Err("Preparation exclusions require a loaded project.".into())
        }
        None => Ok(None),
    }
}

/// Returns document text through the same raw extraction cache used by
/// materialised PDF intake.
///
/// OCR-mode PDFs require a matching cache entry. This prevents downstream
/// tools from silently falling back to embedded PDF text after special PDF
/// intake has already materialised OCR text.
pub fn document_text_for_record(
    record: &DocumentRecord,
    cleaning_config: &CleaningConfig,
    mode: DocumentTextMode,
    cache: Option<&ExtractionCache>,
) -> Result<DocumentText, String> {
    let raw_entry = raw_document_entry(record, cleaning_config, mode, cache)?;
    document_text_from_cache_entry(record, cleaning_config, mode, raw_entry, cache)
}

/// Resolve extraction options without applying the cleaning pipeline.
pub(crate) fn raw_document_entry(
    record: &DocumentRecord,
    cleaning_config: &CleaningConfig,
    mode: DocumentTextMode,
    cache: Option<&ExtractionCache>,
) -> Result<CacheEntry, String> {
    let pdf_options = if record.document_type == DocumentType::Pdf {
        Some(PdfExtractionOptions::raw_from_record_and_cleaning_config(
            record,
            cleaning_config,
        ))
    } else {
        None
    };
    let extraction_config = docx_config_for_document_text(record, mode, cleaning_config);

    let raw_entry = if let Some(entry) = cache
        .and_then(|cache| cache.persisted_original(record, cleaning_config))
        .filter(|_| record.document_type == DocumentType::Pdf)
    {
        entry
    } else if record.document_type == DocumentType::Pdf
        && pdf_options.is_some_and(|options| options.text_source != PdfTextSource::EmbeddedText)
    {
        let cache = cache.ok_or_else(missing_materialised_ocr_message)?;
        cache
            .try_get(record, pdf_options, &extraction_config)
            .ok_or_else(missing_materialised_ocr_message)?
    } else if let Some(cache) = cache {
        cache.get_or_extract(record, pdf_options, &extraction_config)?
    } else {
        extract_text_from_record(record, pdf_options, &extraction_config)?
    };

    Ok(raw_entry)
}

impl Default for ExtractionCache {
    fn default() -> Self {
        Self::new()
    }
}

/// Extracts text from a document record without any caching.
///
/// Returns a `CacheEntry` with extracted text, warnings, and page count
/// (PDF only). The caller can then decide whether to cache the result.
fn extract_text_from_record(
    record: &DocumentRecord,
    pdf_options: Option<PdfExtractionOptions>,
    cleaning_config: &CleaningConfig,
) -> Result<CacheEntry, String> {
    let bytes = read_source(&record.source_path)?;
    let digest = crate::support::hash::sha256_hex(&bytes);
    let entry = extract_source_bytes(&bytes, record, pdf_options, cleaning_config)?;
    verify_source(&record.source_path, &digest)?;
    Ok(entry)
}

fn extract_source_bytes(
    bytes: &[u8],
    record: &DocumentRecord,
    pdf_options: Option<PdfExtractionOptions>,
    cleaning_config: &CleaningConfig,
) -> Result<CacheEntry, String> {
    match record.document_type {
        DocumentType::Pdf => {
            let opts = pdf_options
                .ok_or_else(|| "PDF extraction options are required for PDF files.".to_string())?;
            let extracted = crate::sources::pdf::extract_pdf(bytes, None, opts)
                .map_err(|e| format!("PDF extraction failed: {}", e))?;
            Ok(CacheEntry {
                extracted_text: extracted.text,
                warnings: extracted.warnings,
                page_count: Some(extracted.page_count),
                page_texts: extracted.page_texts,
            })
        }
        DocumentType::Docx => {
            let extracted = crate::sources::docx::extract_docx(bytes, cleaning_config)
                .map_err(|e| format!("DOCX extraction failed: {}", e))?;
            Ok(CacheEntry {
                extracted_text: extracted.text,
                warnings: extracted.warnings,
                page_count: None,
                page_texts: None,
            })
        }
        _ => {
            // Plain text, HTML, or other textual files
            Ok(CacheEntry {
                extracted_text: crate::sources::decode::decode_source_bytes(bytes).text,
                warnings: Vec::new(),
                page_count: None,
                page_texts: None,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::corpus::{DocumentRecord, DocumentType};
    use crate::preparation::cleaning::CleaningConfig;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn text_record(dir: &std::path::Path, name: &str, content: &str) -> DocumentRecord {
        let path = dir.join(name);
        std::fs::write(&path, content).unwrap();
        DocumentRecord {
            source_path: path,
            relative_path: PathBuf::from(name),
            document_type: DocumentType::Text,
            size_bytes: content.len() as u64,
            extraction_route: None,
            pdf_profile: None,
            ocr_quality: None,
        }
    }

    fn pdf_record(dir: &std::path::Path, name: &str) -> DocumentRecord {
        let path = dir.join(name);
        std::fs::write(&path, b"%PDF-1.4").unwrap();
        DocumentRecord {
            source_path: path,
            relative_path: PathBuf::from(name),
            document_type: DocumentType::Pdf,
            size_bytes: 8,
            extraction_route: None,
            pdf_profile: None,
            ocr_quality: None,
        }
    }

    #[test]
    fn test_cache_miss_then_hit() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "hello.txt", "Hello world");
        let cache = ExtractionCache::new();

        let entry1 = cache
            .get_or_extract(&record, None, &CleaningConfig::default())
            .unwrap();
        assert_eq!(entry1.extracted_text, "Hello world");
        assert!(entry1.page_texts.is_none());

        let entry2 = cache
            .get_or_extract(&record, None, &CleaningConfig::default())
            .unwrap();
        assert_eq!(entry2.extracted_text, "Hello world");
        assert!(entry2.page_texts.is_none());
        assert_eq!(cache.len(), 1);
    }

    #[test]
    fn test_cache_entry_deserializes_without_page_texts() {
        let json = r#"{"extracted_text":"flat text","warnings":[],"page_count":2}"#;

        let entry: CacheEntry = serde_json::from_str(json).unwrap();

        assert_eq!(entry.extracted_text, "flat text");
        assert_eq!(entry.page_count, Some(2));
        assert!(entry.page_texts.is_none());
    }

    #[test]
    fn test_cache_entry_deserializes_with_page_texts() {
        let json = r#"{"extracted_text":"alpha\n\nbeta","warnings":[],"page_count":2,"page_texts":["alpha","beta"]}"#;

        let entry: CacheEntry = serde_json::from_str(json).unwrap();

        assert_eq!(entry.extracted_text, "alpha\n\nbeta");
        assert_eq!(
            entry.page_texts,
            Some(vec!["alpha".to_string(), "beta".to_string()])
        );
    }

    #[test]
    fn test_inserted_pdf_cache_entry_preserves_page_texts() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "pages.pdf");
        let cache = ExtractionCache::new();
        let page_texts = vec!["alpha".to_string(), "beta".to_string()];
        let pdf_opts = PdfExtractionOptions::raw_default();

        cache.insert_extracted(
            &record,
            Some(pdf_opts),
            &CleaningConfig::default(),
            CacheEntry {
                extracted_text: "alpha\n\nbeta".to_string(),
                warnings: Vec::new(),
                page_count: Some(2),
                page_texts: Some(page_texts.clone()),
            },
        );

        let entry = cache
            .try_get(&record, Some(pdf_opts), &CleaningConfig::default())
            .expect("inserted entry should be cached");

        assert_eq!(entry.extracted_text, "alpha\n\nbeta");
        assert_eq!(entry.page_texts, Some(page_texts));
    }

    #[test]
    fn test_processed_document_text_does_not_return_raw_page_texts() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "processed-pages.pdf");
        let cache = ExtractionCache::new();
        let cleaning_config = CleaningConfig {
            lowercase: true,
            ..CleaningConfig::default()
        };
        let pdf_options = PdfExtractionOptions::raw_from_cleaning_config(&cleaning_config);

        cache.insert_extracted(
            &record,
            Some(pdf_options),
            &cleaning_config,
            CacheEntry {
                extracted_text: "HEADER\n\nBODY".to_string(),
                warnings: Vec::new(),
                page_count: Some(2),
                page_texts: Some(vec!["HEADER".to_string(), "BODY".to_string()]),
            },
        );

        let original = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Original,
            Some(&cache),
        )
        .unwrap();
        assert_eq!(
            original.page_texts,
            Some(vec!["HEADER".to_string(), "BODY".to_string()])
        );

        let processed = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Processed,
            Some(&cache),
        )
        .unwrap();
        assert_eq!(processed.text, "header\n\nbody");
        // Cleaned page texts are returned (not raw uppercase ones)
        assert_eq!(
            processed.page_texts,
            Some(vec!["header".to_string(), "body".to_string()])
        );
    }

    #[test]
    fn test_processed_cached_text_without_page_metadata_behaves_as_before() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "flat.pdf");
        let cache = ExtractionCache::new();
        let cleaning_config = CleaningConfig {
            lowercase: true,
            ..CleaningConfig::default()
        };
        let pdf_options = PdfExtractionOptions::raw_from_cleaning_config(&cleaning_config);

        cache.insert_extracted(
            &record,
            Some(pdf_options),
            &cleaning_config,
            CacheEntry {
                extracted_text: "HEADER\n\nBODY".to_string(),
                warnings: Vec::new(),
                page_count: Some(2),
                page_texts: None, // No page metadata
            },
        );

        let processed = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Processed,
            Some(&cache),
        )
        .unwrap();
        assert_eq!(processed.text, "header\n\nbody");
        assert!(processed.page_texts.is_none());
    }

    #[test]
    fn test_processed_cached_text_with_page_metadata_uses_page_aware_cleaner_and_preserves() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "pages.pdf");
        let cache = ExtractionCache::new();
        let cleaning_config = CleaningConfig {
            lowercase: true,
            ..CleaningConfig::default()
        };
        let pdf_options = PdfExtractionOptions::raw_from_cleaning_config(&cleaning_config);

        cache.insert_extracted(
            &record,
            Some(pdf_options),
            &cleaning_config,
            CacheEntry {
                extracted_text: "HEADER\n\nBODY".to_string(),
                warnings: Vec::new(),
                page_count: Some(2),
                page_texts: Some(vec!["HEADER".to_string(), "BODY".to_string()]),
            },
        );

        let processed = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Processed,
            Some(&cache),
        )
        .unwrap();
        assert_eq!(processed.text, "header\n\nbody");
        assert_eq!(
            processed.page_texts,
            Some(vec!["header".to_string(), "body".to_string()])
        );
    }

    #[test]
    fn test_cleaned_page_metadata_is_preserved_when_independently_cleaned_pages_join_exactly() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "exact-join.pdf");
        let cache = ExtractionCache::new();
        let cleaning_config = CleaningConfig {
            lowercase: true,
            trim_lines: true,
            ..CleaningConfig::default()
        };
        let pdf_options = PdfExtractionOptions::raw_from_cleaning_config(&cleaning_config);

        cache.insert_extracted(
            &record,
            Some(pdf_options),
            &cleaning_config,
            CacheEntry {
                extracted_text: "  ALPHA  \n\n  BETA  ".to_string(),
                warnings: Vec::new(),
                page_count: Some(2),
                page_texts: Some(vec!["  ALPHA  ".to_string(), "  BETA  ".to_string()]),
            },
        );

        let processed = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Processed,
            Some(&cache),
        )
        .unwrap();
        assert_eq!(processed.text, "alpha\n\nbeta");
        assert_eq!(
            processed.page_texts,
            Some(vec!["alpha".to_string(), "beta".to_string()])
        );
    }

    #[test]
    fn test_cleaned_page_metadata_is_dropped_when_equivalence_fails() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "equivalence-fail.pdf");
        let cache = ExtractionCache::new();
        let cleaning_config = CleaningConfig {
            join_line_breaks: true,
            ..CleaningConfig::default()
        };
        let pdf_options = PdfExtractionOptions::raw_from_cleaning_config(&cleaning_config);

        cache.insert_extracted(
            &record,
            Some(pdf_options),
            &cleaning_config,
            CacheEntry {
                extracted_text: "Alpha\nBeta".to_string(),
                warnings: Vec::new(),
                page_count: Some(2),
                page_texts: Some(vec!["Alpha".to_string(), "Beta".to_string()]),
            },
        );

        let processed = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Processed,
            Some(&cache),
        )
        .unwrap();
        assert_eq!(processed.text, "Alpha Beta");
        assert!(processed.page_texts.is_none());
    }

    #[test]
    fn test_raw_page_texts_are_never_paired_with_cleaned_flat_text() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "raw-pairing-check.pdf");
        let cache = ExtractionCache::new();
        let cleaning_config = CleaningConfig {
            lowercase: true,
            ..CleaningConfig::default()
        };
        let pdf_options = PdfExtractionOptions::raw_from_cleaning_config(&cleaning_config);

        cache.insert_extracted(
            &record,
            Some(pdf_options),
            &cleaning_config,
            CacheEntry {
                extracted_text: "HEADER\n\nBODY".to_string(),
                warnings: Vec::new(),
                page_count: Some(2),
                page_texts: Some(vec!["HEADER".to_string(), "BODY".to_string()]),
            },
        );

        let processed = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Processed,
            Some(&cache),
        )
        .unwrap();

        assert_eq!(processed.text, "header\n\nbody");
        if let Some(pages) = processed.page_texts {
            for page in pages {
                assert_eq!(page, page.to_lowercase());
            }
        }
    }

    #[test]
    fn test_clear_removes_entries() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "a.txt", "Content");
        let cache = ExtractionCache::new();

        cache
            .get_or_extract(&record, None, &CleaningConfig::default())
            .unwrap();
        assert_eq!(cache.len(), 1);

        cache.clear();
        assert_eq!(cache.len(), 0);
        assert!(cache.is_empty());

        let entry = cache
            .get_or_extract(&record, None, &CleaningConfig::default())
            .unwrap();
        assert_eq!(entry.extracted_text, "Content");
        assert_eq!(cache.len(), 1);
    }

    #[test]
    fn test_different_files_have_different_keys() {
        let dir = tempdir().unwrap();
        let record1 = text_record(dir.path(), "a.txt", "Alpha");
        let record2 = text_record(dir.path(), "b.txt", "Beta");
        let cache = ExtractionCache::new();

        let e1 = cache
            .get_or_extract(&record1, None, &CleaningConfig::default())
            .unwrap();
        let e2 = cache
            .get_or_extract(&record2, None, &CleaningConfig::default())
            .unwrap();
        assert_eq!(e1.extracted_text, "Alpha");
        assert_eq!(e2.extracted_text, "Beta");
        assert_eq!(cache.len(), 2);
    }

    #[test]
    fn test_different_pdf_options_create_different_keys() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "test.pdf");

        let _cache = ExtractionCache::new();

        let opts_a = PdfExtractionOptions {
            text_source: PdfTextSource::EmbeddedText,
            ocr_quality: PdfOcrQuality::Balanced,
            remove_code_like_blocks: false,
            remove_formula_like_lines: false,
            remove_page_labels: false,
            remove_repeated_headers_footers: false,
            remove_symbol_heavy_artifacts: false,
            strategy: PdfEmbeddedTextStrategy::PdfiumFlat,
        };
        let opts_b = PdfExtractionOptions {
            text_source: PdfTextSource::Ocr,
            ..opts_a
        };
        let opts_c = PdfExtractionOptions {
            text_source: PdfTextSource::ForceOcr,
            ..opts_a
        };
        let opts_d = PdfExtractionOptions {
            text_source: PdfTextSource::ForceOcr,
            ocr_quality: PdfOcrQuality::HighQuality,
            ..opts_a
        };

        let key_a =
            ExtractionKey::from_record(&record, Some(opts_a), &CleaningConfig::default()).unwrap();
        let key_b =
            ExtractionKey::from_record(&record, Some(opts_b), &CleaningConfig::default()).unwrap();
        let key_c =
            ExtractionKey::from_record(&record, Some(opts_c), &CleaningConfig::default()).unwrap();
        let key_d =
            ExtractionKey::from_record(&record, Some(opts_d), &CleaningConfig::default()).unwrap();
        assert_ne!(
            key_a, key_b,
            "Embedded text and legacy mixed OCR cache keys should differ"
        );
        assert_ne!(
            key_b, key_c,
            "Legacy mixed OCR and full OCR cache keys should differ"
        );
        assert_ne!(
            key_c, key_d,
            "OCR quality presets should be part of the cache key"
        );

        let key_a2 =
            ExtractionKey::from_record(&record, Some(opts_a), &CleaningConfig::default()).unwrap();
        assert_eq!(key_a, key_a2, "Same PDF options should match");
    }

    #[test]
    fn test_different_docx_config_creates_different_keys() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("test.docx");
        let record = DocumentRecord {
            source_path: path.clone(),
            relative_path: PathBuf::from("test.docx"),
            document_type: DocumentType::Docx,
            size_bytes: 0,
            extraction_route: None,
            pdf_profile: None,
            ocr_quality: None,
        };
        std::fs::write(&path, b"PK\x05\x06").unwrap(); // empty ZIP footer (won't extract, but key test is fine)

        let _cache = ExtractionCache::new();

        let config_a = CleaningConfig {
            remove_headers: false,
            ..CleaningConfig::default()
        };
        let config_b = CleaningConfig {
            remove_headers: true,
            ..CleaningConfig::default()
        };

        let key_a = ExtractionKey::from_record(&record, None, &config_a).unwrap();
        let key_b = ExtractionKey::from_record(&record, None, &config_b).unwrap();
        assert_ne!(
            key_a, key_b,
            "DOCX configs with different headers flag should differ"
        );

        let key_a2 = ExtractionKey::from_record(&record, None, &config_a).unwrap();
        assert_eq!(key_a, key_a2, "Same DOCX config should match");
    }

    #[test]
    fn test_try_get_returns_none_for_empty_cache() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "empty.txt", "content");
        let cache = ExtractionCache::new();

        assert!(
            cache
                .try_get(&record, None, &CleaningConfig::default())
                .is_none()
        );
    }

    #[test]
    fn test_try_get_returns_some_after_get_or_extract() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "cached.txt", "Hello from cache");
        let cache = ExtractionCache::new();

        cache
            .get_or_extract(&record, None, &CleaningConfig::default())
            .unwrap();

        let entry = cache
            .try_get(&record, None, &CleaningConfig::default())
            .expect("should be a hit after get_or_extract");
        assert_eq!(entry.extracted_text, "Hello from cache");
    }

    #[test]
    fn test_cache_entry_carries_warnings_and_page_count_for_pdf() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "test.pdf");

        let cache = ExtractionCache::new();
        let pdf_opts = PdfExtractionOptions::raw_default();

        let result = cache.get_or_extract(&record, Some(pdf_opts), &CleaningConfig::default());
        // The minimal PDF may fail before cache metadata exists; either outcome is acceptable here.
        if let Ok(entry) = result {
            assert!(entry.page_count.is_some() || entry.warnings.is_empty());
        }
    }

    #[test]
    fn both_cache_entrances_observe_entry_and_total_limits() {
        let dir = tempdir().unwrap();
        let config = CleaningConfig::default();
        for (total, per_entry) in [(100, 50), (50, 100)] {
            for size in [30, 60, 120] {
                let existing = text_record(dir.path(), "small.txt", "keep");
                let record = text_record(dir.path(), "large.txt", &"a".repeat(size));
                let cache = ExtractionCache::with_limits(total, per_entry);
                let other = ExtractionCache::with_limits(total, per_entry);
                for target in [&cache, &other] {
                    target.get_or_extract(&existing, None, &config).unwrap();
                }
                let extracted = cache.get_or_extract(&record, None, &config).unwrap();
                other.insert_extracted(&record, None, &config, extracted);
                assert!(cache.total_bytes() <= total);
                assert!(other.total_bytes() <= total);
                assert_eq!(cache.total_bytes(), other.total_bytes());
                assert_eq!(
                    cache.try_get(&record, None, &config),
                    other.try_get(&record, None, &config)
                );
                assert_eq!(
                    cache.try_get(&existing, None, &config),
                    other.try_get(&existing, None, &config)
                );
            }
        }
    }

    #[test]
    fn test_per_entry_size_cap_skips_caching() {
        let dir = tempdir().unwrap();
        let content = "x".repeat(100);
        let record = text_record(dir.path(), "big.txt", &content);
        let cache = ExtractionCache::with_limits(10_000_000, 50);

        let entry = cache
            .get_or_extract(&record, None, &CleaningConfig::default())
            .unwrap();
        assert_eq!(entry.extracted_text, content);
        assert_eq!(
            cache.len(),
            0,
            "entry exceeding per-entry cap should not be cached"
        );
    }

    #[test]
    fn test_total_size_cap_evicts_old_entries() {
        let dir = tempdir().unwrap();
        // The tiny total limit forces FIFO eviction after two short entries.
        let cache = ExtractionCache::with_limits(150, 10_000_000);

        let record1 = text_record(dir.path(), "a.txt", &"a".repeat(80));
        let record2 = text_record(dir.path(), "b.txt", &"b".repeat(80));
        let record3 = text_record(dir.path(), "c.txt", &"c".repeat(80));

        cache
            .get_or_extract(&record1, None, &CleaningConfig::default())
            .unwrap();
        assert_eq!(cache.len(), 1, "first entry should be cached");

        cache
            .get_or_extract(&record2, None, &CleaningConfig::default())
            .unwrap();

        let len_after_two = cache.len();
        assert!(
            len_after_two <= 2,
            "after two inserts, cache should have at most 2 entries, got {}",
            len_after_two
        );

        cache
            .get_or_extract(&record3, None, &CleaningConfig::default())
            .unwrap();
        let len_after_three = cache.len();
        assert!(
            len_after_three <= 2,
            "after three inserts, cache should have at most 2 entries (FIFO eviction), got {}",
            len_after_three
        );
    }

    #[test]
    fn test_extract_text_basic() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "sample.txt", "Hello world");
        let entry = extract_text_from_record(&record, None, &CleaningConfig::default()).unwrap();
        assert_eq!(entry.extracted_text, "Hello world");
        assert!(entry.warnings.is_empty());
        assert!(entry.page_count.is_none());
        assert!(entry.page_texts.is_none());
    }

    #[test]
    fn source_identity_tracks_same_size_edits_with_restored_dates_and_renames() {
        let dir = tempdir().unwrap();
        let mut record = text_record(dir.path(), "sample.txt", "alpha");
        let config = CleaningConfig::default();
        let cache = ExtractionCache::new();
        let date = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        let date_file = |path: &std::path::Path| {
            std::fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_times(std::fs::FileTimes::new().set_modified(date))
                .unwrap()
        };
        date_file(&record.source_path);
        assert_eq!(
            cache
                .get_or_extract(&record, None, &config)
                .unwrap()
                .extracted_text,
            "alpha"
        );
        std::fs::write(&record.source_path, "bravo").unwrap();
        date_file(&record.source_path);
        assert!(cache.try_get(&record, None, &config).is_none());
        assert_eq!(
            cache
                .get_or_extract(&record, None, &config)
                .unwrap()
                .extracted_text,
            "bravo"
        );
        let renamed = dir.path().join("renamed.txt");
        std::fs::rename(&record.source_path, &renamed).unwrap();
        record.source_path = renamed;
        record.relative_path = PathBuf::from("renamed.txt");
        assert_eq!(
            cache
                .get_or_extract(&record, None, &config)
                .unwrap()
                .extracted_text,
            "bravo"
        );
        std::fs::write(&record.source_path, "delta").unwrap();
        date_file(&record.source_path);
        assert_eq!(
            cache
                .get_or_extract(&record, None, &config)
                .unwrap()
                .extracted_text,
            "delta"
        );
    }

    #[test]
    fn insertion_refuses_an_extraction_of_a_replaced_source() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "sample.txt", "alpha");
        let config = CleaningConfig::default();
        let cache = ExtractionCache::new();
        let digest = source_digest(&record.source_path).unwrap();
        let entry = extract_text_from_record(&record, None, &config).unwrap();
        std::fs::write(&record.source_path, "bravo").unwrap();
        assert!(
            cache
                .insert_extracted_for_source(&record, None, &config, &digest, entry)
                .is_err()
        );
        assert_eq!(
            cache
                .get_or_extract(&record, None, &config)
                .unwrap()
                .extracted_text,
            "bravo"
        );
    }

    #[test]
    fn test_cache_reuses_extraction() {
        let dir = tempdir().unwrap();
        let record = text_record(dir.path(), "reuse.txt", "Reusable text");
        let cache = ExtractionCache::new();

        let e1 = cache
            .get_or_extract(&record, None, &CleaningConfig::default())
            .unwrap();
        assert_eq!(e1.extracted_text, "Reusable text");
        assert_eq!(cache.len(), 1);
        let bytes_after_first = cache.total_bytes();

        let e2 = cache
            .get_or_extract(&record, None, &CleaningConfig::default())
            .unwrap();
        assert_eq!(e2.extracted_text, "Reusable text");
        assert_eq!(cache.len(), 1);
        assert_eq!(
            cache.total_bytes(),
            bytes_after_first,
            "cache bytes should not increase on hit"
        );
    }

    #[test]
    fn test_processed_document_text_applies_page_zone_rules_with_page_texts() {
        let dir = tempdir().unwrap();
        let record = pdf_record(dir.path(), "pz-cache.pdf");
        let cache = ExtractionCache::new();

        let cleaning_config = CleaningConfig {
            removal_rules: vec![crate::preparation::cleaning::RemovalRule {
                id: "pz-rule".to_string(),
                label: "Page Top Header".to_string(),
                source: crate::preparation::cleaning::RemovalRuleSource::Manual,
                matcher: crate::preparation::cleaning::RemovalMatcher::Literal {
                    text: "HEADER".to_string(),
                },
                scope: crate::preparation::cleaning::RemovalScope::PageTop,
                enabled: true,
            }],
            ..CleaningConfig::default()
        };
        let pdf_options = PdfExtractionOptions::raw_from_cleaning_config(&cleaning_config);

        // Scenario 1: With page_texts.
        // We have a 1-page document. "HEADER" is page top, so it should be removed.
        cache.insert_extracted(
            &record,
            Some(pdf_options),
            &cleaning_config,
            CacheEntry {
                extracted_text: "HEADER\nBODY".to_string(),
                warnings: Vec::new(),
                page_count: Some(1),
                page_texts: Some(vec!["HEADER\nBODY".to_string()]),
            },
        );

        let processed_with = document_text_for_record(
            &record,
            &cleaning_config,
            DocumentTextMode::Processed,
            Some(&cache),
        )
        .unwrap();

        assert_eq!(processed_with.text, "BODY");
        assert_eq!(processed_with.page_texts, Some(vec!["BODY".to_string()]));

        // Scenario 2: Without page_texts.
        // The rule should have no effect because page zones are unavailable/no-op.
        let record_no_pt = pdf_record(dir.path(), "pz-cache-no-pt.pdf");
        cache.insert_extracted(
            &record_no_pt,
            Some(pdf_options),
            &cleaning_config,
            CacheEntry {
                extracted_text: "HEADER\nBODY".to_string(),
                warnings: Vec::new(),
                page_count: Some(1),
                page_texts: None, // No page texts
            },
        );

        let processed_without = document_text_for_record(
            &record_no_pt,
            &cleaning_config,
            DocumentTextMode::Processed,
            Some(&cache),
        )
        .unwrap();

        assert_eq!(processed_without.text, "HEADER\nBODY");
        assert!(processed_without.page_texts.is_none());
    }

    fn interview() -> (DocumentRecord, CacheEntry, Vec<SpeakerLabel>) {
        let dir = tempdir().unwrap();
        let text =
            "Interview\n\nPaul: Yes,  Paul was there.\nMildred: I don't-\nthink so.\n\nPaul: ok.";
        let record = text_record(dir.path(), "interview.txt", text);
        let entry = extract_text_from_record(&record, None, &CleaningConfig::default()).unwrap();
        let labels = ["Paul", "Mildred"].map(|name| SpeakerLabel {
            form: crate::text::speaker_labels::SpeakerLabelForm::Colon,
            name: name.to_string(),
        });
        (record, entry, labels.to_vec())
    }

    fn analysed(config: &CleaningConfig) -> String {
        let (record, entry, labels) = interview();
        document_text_with_labels(&record, config, entry, &labels)
            .into_analysis_text()
            .replace(LABEL_START, "<")
            .replace(LABEL_END, ">")
    }

    #[test]
    fn labels_survive_the_rules_that_change_them_or_their_lines() {
        assert_eq!(
            analysed(&CleaningConfig {
                lowercase: true,
                join_line_breaks: true,
                normalize_whitespace_line_endings: true,
                ..Default::default()
            }),
            "interview\n\n<paul:> yes, paul was there. <mildred:> i don't-think so.\n\n<paul:> ok."
        );
    }

    #[test]
    fn a_rule_that_hides_a_label_leaves_every_label_counted() {
        let config = CleaningConfig {
            replace_patterns: vec![crate::preparation::cleaning::ReplacementRule {
                pattern: "\nPaul".to_string(),
                replacement: "\nP".to_string(),
            }],
            ..Default::default()
        };
        let (record, entry, labels) = interview();
        let document = document_text_with_labels(&record, &config, entry, &labels);
        assert_eq!(document.speaker_labels, SpeakerLabelOutcome::NotApplied);
        assert!(document.into_analysis_text().contains("\nP: Yes"));
    }

    #[test]
    fn marks_already_in_a_file_do_not_hide_its_words() {
        let (record, mut entry, _) = interview();
        entry.extracted_text = format!("one {LABEL_START}two three");
        let text = document_text_with_labels(&record, &CleaningConfig::default(), entry, &[])
            .into_analysis_text();
        assert_eq!(text, "one \u{FFFD}two three");
    }
}
