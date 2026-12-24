use crate::runtime::cancellation::ActiveCancellation;
use crate::runtime::sync::{read_recover, write_recover};
use corpuswright_core::preparation::cleaning::{PdfOcrQuality, PdfTextSource};
use corpuswright_core::sources::pdf::PdfPageRangeResult;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, RwLock, TryLockError};

const PDF_PAGE_RANGE_CACHE_RESOURCE: &str = "PDF page-range cache";

pub(crate) struct PdfIntakeState {
    pub(crate) cancel: ActiveCancellation,
    pub(crate) extraction: Mutex<()>,
}

impl PdfIntakeState {
    /// Allows one extraction at a time. An extraction that panicked leaves nothing
    /// to repair, so it does not prevent the next one.
    pub(crate) fn start_extraction(&self) -> Result<MutexGuard<'_, ()>, String> {
        match self.extraction.try_lock() {
            Ok(job) => Ok(job),
            Err(TryLockError::Poisoned(poisoned)) => Ok(poisoned.into_inner()),
            Err(TryLockError::WouldBlock) => Err("PDF extraction is already running.".to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct PdfPageRangeCacheKey {
    pub(crate) source_path: PathBuf,
    pub(crate) size_bytes: u64,
    pub(crate) modified_time_secs: Option<u64>,
    pub(crate) start_page_index: usize,
    pub(crate) page_count: usize,
    pub(crate) max_chars_per_page: Option<usize>,
    pub(crate) text_source: PdfTextSource,
    pub(crate) ocr_quality: PdfOcrQuality,
    pub(crate) cleaning_config_json: String,
    pub(crate) ocr_model_identity: Option<String>,
}

pub(crate) struct PdfPageRangeCache {
    pub(crate) inner: RwLock<HashMap<PdfPageRangeCacheKey, PdfPageRangeResult>>,
}

impl PdfPageRangeCache {
    pub(crate) fn new() -> Self {
        Self {
            inner: RwLock::new(HashMap::new()),
        }
    }

    pub(crate) fn get(&self, key: &PdfPageRangeCacheKey) -> Option<PdfPageRangeResult> {
        read_recover(&self.inner, PDF_PAGE_RANGE_CACHE_RESOURCE)
            .get(key)
            .cloned()
    }

    pub(crate) fn insert(&self, key: PdfPageRangeCacheKey, result: PdfPageRangeResult) {
        write_recover(&self.inner, PDF_PAGE_RANGE_CACHE_RESOURCE).insert(key, result);
    }

    pub(crate) fn clear(&self) {
        write_recover(&self.inner, PDF_PAGE_RANGE_CACHE_RESOURCE).clear();
    }
}
