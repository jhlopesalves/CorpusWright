//! Resolves stored exclusions once per processing operation against the whole project.
use super::{
    PreparationExclusionReport, ResolvedPreparationExclusions, load_exclusions, resolve_exclusions,
    save_exclusions,
};
use crate::CleaningConfig;
use crate::corpus::DocumentRecord;
use crate::sources::cache::{
    CacheEntry, DocumentTextMode, ExtractionCache, document_text_for_record,
};
use crate::support::fs::{FileTime, known_write};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

/// Serialises file updates and applicability refreshes in this process. Readers
/// take a snapshot; they do not retain this lock during document processing.
static FILE_LOCK: Mutex<()> = Mutex::new(());
pub fn exclusions_file_lock() -> Result<MutexGuard<'static, ()>, String> {
    FILE_LOCK
        .lock()
        .map_err(|_| "Preparation exclusions lock is unavailable.".into())
}

pub type ProjectSourceReader =
    dyn Fn(&DocumentRecord, &CleaningConfig) -> Option<CacheEntry> + Send + Sync;

/// What tells the contents of a source from any others.
#[derive(Clone, PartialEq, Eq)]
enum SourceStamp {
    Sha256(String),
    Written(FileTime),
}

struct CachedResolution {
    config: CleaningConfig,
    stamps: Vec<Option<SourceStamp>>,
    digest: Option<String>,
    resolved: Arc<ResolvedPreparationExclusions>,
}

/// The complete project roster and its persisted PDF extraction reader. The
/// reader supplies the same original text even when the raw cache evicts it.
pub struct ProjectPreparation {
    root: PathBuf,
    required: bool,
    records: Vec<DocumentRecord>,
    present_ids: BTreeSet<String>,
    source_reader: Option<Arc<ProjectSourceReader>>,
    cached: Mutex<Option<CachedResolution>>,
}

impl ProjectPreparation {
    pub fn new(
        root: PathBuf,
        required: bool,
        records: Vec<DocumentRecord>,
        present_ids: BTreeSet<String>,
        source_reader: Option<Arc<ProjectSourceReader>>,
    ) -> Result<Self, String> {
        let set = load_exclusions(&root, required)?;
        if !required && !set.entries.is_empty() {
            return Err(
                "This project has exclusions but its project version does not support them.".into(),
            );
        }
        Ok(Self {
            root,
            required,
            records,
            present_ids,
            source_reader,
            cached: Mutex::new(None),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn read_extraction(
        &self,
        record: &DocumentRecord,
        config: &CleaningConfig,
    ) -> Option<CacheEntry> {
        self.source_reader
            .as_ref()
            .and_then(|reader| reader(record, config))
    }

    pub(crate) fn invalidate(&self) {
        if let Ok(mut cached) = self.cached.lock() {
            *cached = None;
        }
    }

    fn stamps(&self) -> Vec<Option<SourceStamp>> {
        self.records
            .iter()
            .map(|record| {
                let path = &record.source_path;
                known_write(path).map(SourceStamp::Written).or_else(|| {
                    crate::sources::cache::source_digest(path)
                        .ok()
                        .map(SourceStamp::Sha256)
                })
            })
            .collect()
    }

    pub(crate) fn validate_digest(
        &self,
        config: &CleaningConfig,
    ) -> Result<super::PreparationExclusionSet, String> {
        let _guard = exclusions_file_lock()?;
        let set = load_exclusions(&self.root, self.required)?;
        if set.digest() != config.prepare_exclusions_digest {
            return Err("Preparation exclusions have changed. Reload the current project exclusions before processing.".into());
        }
        Ok(set)
    }

    /// Check the sidecar on every operation. An invalid file or a stale request
    /// fails before any text can be processed through a cached decision set.
    pub(crate) fn resolve(
        &self,
        config: &CleaningConfig,
        cache: &ExtractionCache,
        force_refresh: bool,
    ) -> Result<Arc<ResolvedPreparationExclusions>, String> {
        let _file_guard = exclusions_file_lock()?;
        let set = load_exclusions(&self.root, self.required)?;
        let digest = set.digest();
        if !self.required && digest.is_some() {
            return Err(
                "This project has exclusions but its project version does not support them.".into(),
            );
        }
        if config.prepare_exclusions_digest != digest {
            return Err("Preparation exclusions have changed. Reload the current project exclusions before processing.".into());
        }
        let mut cached = self
            .cached
            .lock()
            .map_err(|_| "Preparation exclusion resolution is unavailable.".to_string())?;
        let stamps = if digest.is_some() {
            self.stamps()
        } else {
            Vec::new()
        };
        if !force_refresh
            && let Some(previous) = cached.as_ref()
            && previous.config == *config
            && previous.stamps == stamps
            && previous.digest == digest
        {
            return Ok(previous.resolved.clone());
        }
        let resolved = Arc::new(resolve_exclusions(
            &self.root,
            &self.records,
            &self.present_ids,
            &set,
            |record| {
                document_text_for_record(record, config, DocumentTextMode::Original, Some(cache))
                    .map(|document| document.text)
            },
        )?);
        if resolved.report.set != set {
            save_exclusions(&self.root, &resolved.report.set)?;
        }
        *cached = Some(CachedResolution {
            config: config.clone(),
            stamps,
            digest,
            resolved: resolved.clone(),
        });
        Ok(resolved)
    }

    /// A read command reports the current digest even when the interface's previous digest is stale.
    pub(crate) fn report(
        &self,
        config: &CleaningConfig,
        cache: &ExtractionCache,
    ) -> Result<PreparationExclusionReport, String> {
        let mut config = config.clone();
        config.prepare_exclusions_digest = load_exclusions(&self.root, self.required)?.digest();
        self.resolve(&config, cache, true)
            .map(|resolved| resolved.report.clone())
    }
}
