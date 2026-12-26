//! Project-local decisions about original extractions: the lines that are excluded, and the speaker
//! labels that stay visible and are not counted.
pub mod project_context;
use super::inspection::PreparationLineRange;
use crate::corpus::DocumentRecord;
use crate::project::sources::{PROJECT_METADATA_DIR, stable_project_source_id};
use crate::support::hash::sha256_hex;
use crate::text::speaker_labels::{SPEAKER_RULE_VERSION, SpeakerLabel};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use ts_rs::TS;

pub const EXCLUSIONS_VERSION: u32 = 1;
/// A set with speaker labels, which earlier versions of the application refuse to open.
pub const EXCLUSIONS_WITH_LABELS_VERSION: u32 = 2;
pub const EXCLUSIONS_FILE: &str = "prepare-exclusions.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct StoredPreparationExclusion {
    pub source_id: String,
    pub extraction_sha256: String,
    pub ranges: Vec<PreparationLineRange>,
    /// Speaker labels of this text that are not counted.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub labels: Vec<SpeakerLabel>,
    /// An unavailable or changed original extraction leaves the decision pending.
    pub not_applied: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct PreparationExclusionSet {
    pub version: u32,
    pub entries: Vec<StoredPreparationExclusion>,
}

impl Default for PreparationExclusionSet {
    fn default() -> Self {
        Self {
            version: EXCLUSIONS_VERSION,
            entries: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PreparationExclusionReport {
    pub set: PreparationExclusionSet,
    pub digest: Option<String>,
    /// Current source paths with successfully resolved original-text decisions.
    pub applied: Vec<crate::preparation::inspection::PreparationExclusions>,
    /// Current source paths with the speaker labels that are not counted.
    pub speaker_labels: Vec<SourceSpeakerLabels>,
    pub texts_not_applied: usize,
}

/// The speaker labels of one text that are not counted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct SourceSpeakerLabels {
    pub source_path: PathBuf,
    pub labels: Vec<SpeakerLabel>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ExportPreparationExclusions {
    pub digest: String,
    pub ranges: usize,
    pub texts: usize,
}

/// Canonicalise inclusive ranges. Touching and overlapping ranges form one decision.
pub fn merge_ranges(
    mut ranges: Vec<PreparationLineRange>,
    line_count: Option<usize>,
) -> Result<Vec<PreparationLineRange>, String> {
    for range in &ranges {
        if range.start > range.end || line_count.is_some_and(|count| range.end >= count) {
            return Err(format!(
                "Excluded line range {}–{} is outside the original extraction.",
                range.start, range.end
            ));
        }
    }
    ranges.sort_by_key(|range| (range.start, range.end));
    let mut merged: Vec<PreparationLineRange> = Vec::with_capacity(ranges.len());
    for range in ranges {
        if let Some(last) = merged
            .last_mut()
            .filter(|last| range.start <= last.end.saturating_add(1))
        {
            last.end = last.end.max(range.end);
        } else {
            merged.push(range);
        }
    }
    Ok(merged)
}

impl PreparationExclusionSet {
    /// Sort and validate the on-disk decision set, independent of extraction availability.
    pub fn canonicalise(&mut self) -> Result<(), String> {
        if ![EXCLUSIONS_VERSION, EXCLUSIONS_WITH_LABELS_VERSION].contains(&self.version) {
            return Err(format!(
                "Unsupported preparation exclusions version: {}.",
                self.version
            ));
        }
        self.entries.sort_by(|a, b| a.source_id.cmp(&b.source_id));
        let mut previous = None;
        for entry in &mut self.entries {
            if !entry.source_id.strip_prefix("source_").is_some_and(|id| {
                id.len() == 24
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
            }) {
                return Err(format!(
                    "Invalid preparation exclusion source ID: {}.",
                    entry.source_id
                ));
            }
            if previous == Some(entry.source_id.as_str()) {
                return Err(format!(
                    "Duplicate preparation exclusion source ID: {}.",
                    entry.source_id
                ));
            }
            previous = Some(entry.source_id.as_str());
            if entry.extraction_sha256.len() != 64
                || !entry
                    .extraction_sha256
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
            {
                return Err(format!(
                    "Invalid original extraction checksum for {}.",
                    entry.source_id
                ));
            }
            entry.ranges = merge_ranges(std::mem::take(&mut entry.ranges), None)?;
            entry.labels.sort();
            entry.labels.dedup();
            if entry
                .labels
                .iter()
                .any(|label| label.name.trim().is_empty())
            {
                return Err(format!("Empty speaker label for {}.", entry.source_id));
            }
            if entry.ranges.is_empty() && entry.labels.is_empty() {
                return Err(format!("Empty exclusion entry for {}.", entry.source_id));
            }
        }
        self.version = if self.has_labels() {
            EXCLUSIONS_WITH_LABELS_VERSION
        } else {
            EXCLUSIONS_VERSION
        };
        Ok(())
    }

    fn has_labels(&self) -> bool {
        self.entries.iter().any(|entry| !entry.labels.is_empty())
    }

    /// A digest of the canonical decisions, excluding the derived applicability flags.
    /// An empty set does not change existing processing signatures.
    pub fn digest(&self) -> Option<String> {
        if self.entries.is_empty() {
            return None;
        }
        let mut canonical = self.clone();
        canonical
            .entries
            .sort_by(|a, b| a.source_id.cmp(&b.source_id));
        for entry in &mut canonical.entries {
            entry.not_applied = false;
        }
        let mut decisions =
            serde_json::to_vec(&canonical).expect("exclusion decisions are serialisable");
        if self.has_labels() {
            decisions.extend(SPEAKER_RULE_VERSION.to_le_bytes());
        }
        Some(sha256_hex(&decisions))
    }

    /// Replace the excluded lines of a source, against its current original extraction.
    pub fn replace(
        &mut self,
        source_id: String,
        original: &str,
        ranges: Vec<PreparationLineRange>,
    ) -> Result<(), String> {
        let ranges = merge_ranges(ranges, Some(original.lines().count()))?;
        self.replace_with(source_id, original, |entry| entry.ranges = ranges)
    }

    /// Replace the speaker labels of a source that are not counted. Its excluded lines stay when
    /// they belong to the same extraction.
    pub fn replace_labels(
        &mut self,
        source_id: String,
        original: &str,
        labels: Vec<SpeakerLabel>,
    ) -> Result<(), String> {
        self.replace_with(source_id, original, |entry| entry.labels = labels)
    }

    fn replace_with(
        &mut self,
        source_id: String,
        original: &str,
        change: impl FnOnce(&mut StoredPreparationExclusion),
    ) -> Result<(), String> {
        let extraction_sha256 = sha256_hex(original.as_bytes());
        let previous = self
            .entries
            .iter()
            .position(|entry| entry.source_id == source_id)
            .map(|index| self.entries.remove(index));
        let mut entry = match previous {
            Some(entry) if entry.extraction_sha256 == extraction_sha256 => entry,
            // Line numbers mean nothing in another extraction. The names of labels do.
            previous => StoredPreparationExclusion {
                source_id,
                extraction_sha256,
                ranges: Vec::new(),
                labels: previous.map(|entry| entry.labels).unwrap_or_default(),
                not_applied: false,
            },
        };
        entry.not_applied = false;
        change(&mut entry);
        if !entry.ranges.is_empty() || !entry.labels.is_empty() {
            self.entries.push(entry);
        }
        self.canonicalise()
    }

    /// Remove every excluded line and keep the speaker labels.
    pub fn clear_ranges(&mut self) -> Result<(), String> {
        for entry in &mut self.entries {
            entry.ranges.clear();
        }
        self.entries.retain(|entry| !entry.labels.is_empty());
        self.canonicalise()
    }
}

pub fn exclusions_path(root: &Path) -> PathBuf {
    root.join(PROJECT_METADATA_DIR).join(EXCLUSIONS_FILE)
}

/// Read and validate the complete file. Missing files are permitted only for projects without exclusions.
pub fn load_exclusions(root: &Path, required: bool) -> Result<PreparationExclusionSet, String> {
    let path = exclusions_path(root);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && !required => {
            return Ok(PreparationExclusionSet::default());
        }
        Err(error) => {
            return Err(format!(
                "Could not read preparation exclusions ({}): {error}",
                path.display()
            ));
        }
    };
    let mut set: PreparationExclusionSet = serde_json::from_slice(&bytes).map_err(|error| {
        format!(
            "Preparation exclusions are damaged ({}): {error}",
            path.display()
        )
    })?;
    set.canonicalise()
        .map_err(|error| format!("Invalid preparation exclusions: {error}"))?;
    Ok(set)
}

/// Write the new bytes next to the destination; a failed write never truncates the previous file.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_with(path, |file| file.write_all(bytes))
}

fn atomic_write_with(
    path: &Path,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Preparation metadata has no parent directory.".to_string())?;
    std::fs::create_dir_all(parent)
        .map_err(|error| format!("Could not create preparation metadata folder: {error}"))?;
    let mut temp = staged_file(path, parent)
        .map_err(|error| format!("Could not stage preparation metadata: {error}"))?;
    write(temp.as_file_mut())
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|error| format!("Could not write preparation metadata: {error}"))?;
    replace_file(temp, path)
        .map_err(|error| format!("Could not replace preparation metadata: {error}"))
}

/// Windows can refuse to replace a file that another reader has open, such as the
/// interface or an antivirus. Reading takes a moment, so the replacement is tried again.
fn replace_file(mut temp: tempfile::NamedTempFile, path: &Path) -> std::io::Result<()> {
    const WINDOWS_SHARING_VIOLATION: i32 = 32;
    for wait in [10, 20, 40, 80, 160] {
        match temp.persist(path) {
            Ok(_) => return Ok(()),
            Err(refused)
                if cfg!(windows)
                    && (refused.error.kind() == std::io::ErrorKind::PermissionDenied
                        || refused.error.raw_os_error() == Some(WINDOWS_SHARING_VIOLATION)) =>
            {
                temp = refused.file;
                std::thread::sleep(std::time::Duration::from_millis(wait));
            }
            Err(refused) => return Err(refused.error),
        }
    }
    temp.persist(path)
        .map(drop)
        .map_err(|refused| refused.error)
}

/// Temporary files are private to their owner. The new file must keep the access of
/// the one it replaces, or of any other new file, so that shared projects stay shared.
#[cfg(unix)]
fn staged_file(path: &Path, parent: &Path) -> std::io::Result<tempfile::NamedTempFile> {
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o666))
        .tempfile_in(parent)?;
    if let Ok(present) = std::fs::metadata(path) {
        temp.as_file().set_permissions(present.permissions())?;
    }
    Ok(temp)
}

#[cfg(not(unix))]
fn staged_file(_path: &Path, parent: &Path) -> std::io::Result<tempfile::NamedTempFile> {
    tempfile::NamedTempFile::new_in(parent)
}

pub fn save_exclusions(root: &Path, set: &PreparationExclusionSet) -> Result<(), String> {
    let mut canonical = set.clone();
    canonical.canonicalise()?;
    let bytes = serde_json::to_vec_pretty(&canonical)
        .map_err(|error| format!("Could not serialise preparation exclusions: {error}"))?;
    atomic_write(&exclusions_path(root), &bytes)
}

#[derive(Debug, Clone)]
pub struct ResolvedPreparationExclusions {
    pub report: PreparationExclusionReport,
    /// Includes directly identified texts whose old extraction may subsequently return.
    by_path: HashMap<PathBuf, StoredPreparationExclusion>,
}

impl ResolvedPreparationExclusions {
    pub fn entry_for(&self, path: &Path) -> Option<&StoredPreparationExclusion> {
        self.by_path.get(path)
    }
}

/// Resolve against the complete project, independently of the current selection.
/// If some originals are unavailable, a missing-ID decision cannot establish a
/// unique match and waits until all eligible texts can be checked.
pub fn resolve_exclusions(
    root: &Path,
    records: &[DocumentRecord],
    present_ids: &BTreeSet<String>,
    set: &PreparationExclusionSet,
    mut original: impl FnMut(&DocumentRecord) -> Result<String, String>,
) -> Result<ResolvedPreparationExclusions, String> {
    let mut set = set.clone();
    set.canonicalise()?;
    if set.entries.is_empty() {
        return Ok(ResolvedPreparationExclusions {
            report: PreparationExclusionReport {
                set,
                digest: None,
                applied: Vec::new(),
                speaker_labels: Vec::new(),
                texts_not_applied: 0,
            },
            by_path: HashMap::new(),
        });
    }
    let records_by_id: BTreeMap<_, _> = records
        .iter()
        .map(|record| (stable_project_source_id(root, &record.source_path), record))
        .collect();
    let owned: BTreeSet<_> = set
        .entries
        .iter()
        .map(|entry| entry.source_id.clone())
        .collect();
    let needs_recovery = set
        .entries
        .iter()
        .any(|entry| !present_ids.contains(&entry.source_id));
    // Checksum and line count suffice; nothing retains corpus text after hashing it.
    let mut fingerprints = BTreeMap::new();
    for (id, record) in &records_by_id {
        if needs_recovery || owned.contains(id) {
            fingerprints.insert(
                id.clone(),
                original(record)
                    .ok()
                    .map(|text| (sha256_hex(text.as_bytes()), text.lines().count())),
            );
        }
    }
    let mut by_checksum: HashMap<&str, Vec<&String>> = HashMap::new();
    if needs_recovery {
        for (id, fingerprint) in &fingerprints {
            if let Some((checksum, _)) = fingerprint {
                by_checksum.entry(checksum).or_default().push(id);
            }
        }
    }
    let recovery_complete = present_ids
        .iter()
        .all(|id| fingerprints.get(id).is_some_and(Option::is_some));
    // Several absent IDs with the same checksum cannot share a single recovered text.
    let mut missing_by_checksum = HashMap::<String, usize>::new();
    for entry in &set.entries {
        if !present_ids.contains(&entry.source_id) {
            *missing_by_checksum
                .entry(entry.extraction_sha256.clone())
                .or_default() += 1;
        }
    }
    let mut by_path = HashMap::new();
    let mut applied = Vec::new();
    let mut speaker_labels = Vec::new();
    for entry in &mut set.entries {
        entry.not_applied = true;
        let resolved_id = if present_ids.contains(&entry.source_id) {
            Some(&entry.source_id)
        } else if recovery_complete && missing_by_checksum[&entry.extraction_sha256] == 1 {
            by_checksum
                .get(entry.extraction_sha256.as_str())
                .filter(|matches| matches.len() == 1 && !owned.contains(matches[0]))
                .map(|matches| matches[0])
        } else {
            None
        };
        let Some(id) = resolved_id else {
            continue;
        };
        let Some(record) = records_by_id.get(id) else {
            continue;
        };
        if let Some(Some((checksum, line_count))) = fingerprints.get(id)
            && checksum == &entry.extraction_sha256
        {
            merge_ranges(entry.ranges.clone(), Some(*line_count))?;
            entry.not_applied = false;
            if !entry.ranges.is_empty() {
                applied.push(crate::preparation::inspection::PreparationExclusions {
                    source_path: record.source_path.clone(),
                    ranges: entry.ranges.clone(),
                });
            }
            if !entry.labels.is_empty() {
                speaker_labels.push(SourceSpeakerLabels {
                    source_path: record.source_path.clone(),
                    labels: entry.labels.clone(),
                });
            }
        }
        by_path.insert(record.source_path.clone(), entry.clone());
    }
    applied.sort_by(|a, b| a.source_path.cmp(&b.source_path));
    speaker_labels.sort_by(|a, b| a.source_path.cmp(&b.source_path));
    let digest = set.digest();
    let texts_not_applied = set.entries.iter().filter(|entry| entry.not_applied).count();
    Ok(ResolvedPreparationExclusions {
        report: PreparationExclusionReport {
            set,
            digest,
            applied,
            speaker_labels,
            texts_not_applied,
        },
        by_path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interruption_during_staged_write_keeps_previous_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("exclusions.json");
        let old = b"previous decision set";
        atomic_write(&path, old).unwrap();
        let result = atomic_write_with(&path, |file| {
            file.write_all(b"part of new decision set")?;
            Err(std::io::Error::other("interrupted"))
        });
        assert!(result.is_err());
        assert_eq!(std::fs::read(&path).unwrap(), old);
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn replaced_and_new_files_keep_ordinary_access() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        let ordinary = directory.path().join("ordinary.json");
        std::fs::write(&ordinary, b"{}").unwrap();
        let new = directory.path().join("new.json");
        atomic_write(&new, b"{}").unwrap();
        assert_eq!(mode(&new), mode(&ordinary));
        std::fs::set_permissions(&ordinary, std::fs::Permissions::from_mode(0o664)).unwrap();
        atomic_write(&ordinary, b"{ }").unwrap();
        assert_eq!(mode(&ordinary), 0o664);
    }
}
