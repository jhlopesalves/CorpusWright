//! Project operations for persistent original-text range and speaker-label decisions.

use super::manifest::{
    canonical_or_original, load_project_source_records, project_version_for_root,
    save_project_exclusion_set, validated_project_root,
};
use crate::corpus::DocumentRecord;
use crate::preparation::cleaning::CleaningConfig;
use crate::preparation::exclusions::project_context::{
    ProjectPreparation, ProjectSourceReader, exclusions_file_lock,
};
use crate::preparation::exclusions::{
    PreparationExclusionReport, PreparationExclusionSet, SourceSpeakerLabels, load_exclusions,
    resolve_exclusions,
};
use crate::preparation::inspection::{PreparationExclusions, PreparationLineRange};
use crate::project::sources::{
    ProjectSourceKind, load_project_source_manifest, stable_project_source_id,
};
use crate::sources::cache::{DocumentTextMode, ExtractionCache, document_text_for_record};
use crate::text::speaker_labels::SpeakerLabel;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// What an update changes in the decisions of a project.
pub enum PreparationDecisionChange {
    Lines(Vec<PreparationExclusions>),
    Labels(Vec<SourceSpeakerLabels>),
    NoLines,
}

/// Outcome of a persistent exclusion or speaker-label update.
pub struct PreparationUpdateResult {
    pub report: PreparationExclusionReport,
    pub root_path: PathBuf,
    pub changed: bool,
    pub digest: Option<String>,
    pub project_version: u32,
}

/// The new decision for one text.
enum Replacement {
    Lines(Vec<PreparationLineRange>),
    Labels(Vec<SpeakerLabel>),
}

/// Bind registered project sources and an optional persisted PDF reader to the cache.
pub fn bind_project_preparation(
    root: &Path,
    records: &[DocumentRecord],
    cache: &ExtractionCache,
    pdf_reader: Option<Arc<ProjectSourceReader>>,
) -> Result<(), String> {
    let inventory = load_project_source_manifest(root)?;
    let ids = inventory
        .sources
        .iter()
        .filter(|source| source.kind != ProjectSourceKind::Unknown)
        .map(|source| source.id.clone())
        .collect();
    let project = ProjectPreparation::new(
        root.to_path_buf(),
        project_version_for_root(root)? >= 3,
        records.to_vec(),
        ids,
        pdf_reader,
    )?;
    cache.bind_preparation_project(project);
    Ok(())
}

pub fn read_prepare_exclusions(
    root_path: &str,
    cleaning_config: &CleaningConfig,
    cache: &ExtractionCache,
    bind: impl FnOnce(&Path, &[DocumentRecord], &ExtractionCache) -> Result<(), String>,
) -> Result<PreparationExclusionReport, String> {
    let root = validated_project_root(root_path)?;
    let records = load_project_source_records(root_path)?.files;
    bind(&root, &records, cache)?;
    cache.preparation_report(cleaning_config)
}

pub fn update_prepare_exclusions(
    root_path: &str,
    decisions: PreparationDecisionChange,
    config: &CleaningConfig,
    cache: &ExtractionCache,
    mut bind: impl FnMut(&Path, &[DocumentRecord], &ExtractionCache) -> Result<(), String>,
    on_changed: impl FnOnce(),
) -> Result<PreparationUpdateResult, String> {
    let root = validated_project_root(root_path)?;
    let records = load_project_source_records(root_path)?.files;
    bind(&root, &records, cache)?;
    let (old_digest, new_digest, version) = {
        let version = project_version_for_root(&root)?;
        let _guard = exclusions_file_lock()?;
        let mut set = load_exclusions(&root, version >= 3)?;
        let old_digest = set.digest();
        if config.prepare_exclusions_digest != old_digest {
            return Err("Preparation exclusions changed. Read the current exclusions before replacing or clearing them.".into());
        }
        let replacements = match decisions {
            PreparationDecisionChange::Lines(texts) => Some(
                texts
                    .into_iter()
                    .map(|text| (text.source_path, Replacement::Lines(text.ranges)))
                    .collect(),
            ),
            PreparationDecisionChange::Labels(texts) => Some(
                texts
                    .into_iter()
                    .map(|text| (text.source_path, Replacement::Labels(text.labels)))
                    .collect(),
            ),
            PreparationDecisionChange::NoLines => None,
        };
        match replacements {
            Some(replacements) => {
                let inventory = load_project_source_manifest(&root)?;
                let ids = inventory
                    .sources
                    .iter()
                    .filter(|source| source.kind != ProjectSourceKind::Unknown)
                    .map(|source| source.id.clone())
                    .collect();
                set = replaced_exclusions(&root, &records, &ids, set, replacements, |record| {
                    original_text(record, config, cache)
                })?;
            }
            None => set.clear_ranges()?,
        }
        let new_digest = set.digest();
        let version = if old_digest != new_digest {
            save_project_exclusion_set(&root, &set)?
        } else {
            version
        };
        (old_digest, new_digest, version)
    };
    let changed = old_digest != new_digest;
    if changed {
        on_changed();
    }
    bind(&root, &records, cache)?;
    let report = cache.preparation_report(config)?;
    Ok(PreparationUpdateResult {
        report,
        root_path: root,
        changed,
        digest: new_digest,
        project_version: version,
    })
}

/// The decision set after replacing the lines or the labels of the given texts. A text left with
/// neither loses its entry, including one found through its checksum.
fn replaced_exclusions(
    root: &Path,
    records: &[DocumentRecord],
    present_ids: &BTreeSet<String>,
    mut set: PreparationExclusionSet,
    replacements: Vec<(PathBuf, Replacement)>,
    mut original: impl FnMut(&DocumentRecord) -> Result<String, String>,
) -> Result<PreparationExclusionSet, String> {
    let resolved = resolve_exclusions(root, records, present_ids, &set, &mut original)?;
    let by_path: BTreeMap<_, _> = records
        .iter()
        .map(|record| (canonical_or_original(record.source_path.clone()), record))
        .collect();
    let mut seen = BTreeSet::new();
    for (path, replacement) in replacements {
        let path = canonical_or_original(path);
        if !seen.insert(path.clone()) {
            return Err(
                "A text occurs more than once in the exclusion replacement request.".into(),
            );
        }
        let id = stable_project_source_id(root, &path);
        // A moved text keeps its decisions under its new identity.
        if let Some(old_entry) = resolved.entry_for(&path)
            && old_entry.source_id != id
        {
            set.entries.retain(|entry| entry.source_id != id);
            for entry in &mut set.entries {
                if entry.source_id == old_entry.source_id {
                    entry.source_id = id.clone();
                }
            }
        }
        let nothing = match &replacement {
            Replacement::Lines(ranges) => ranges.is_empty(),
            Replacement::Labels(labels) => labels.is_empty(),
        };
        let decided = set.entries.iter().any(|entry| entry.source_id == id);
        if nothing && !decided {
            continue;
        }
        let record = by_path
            .get(&path)
            .ok_or_else(|| format!("Text is not registered in this project: {}", path.display()))?;
        let original = original(record)?;
        match replacement {
            Replacement::Lines(ranges) => set.change_ranges(id, &original, ranges)?,
            Replacement::Labels(labels) => set.change_labels(id, &original, labels),
        }
    }
    set.canonicalise()?;
    Ok(set)
}

fn original_text(
    record: &DocumentRecord,
    config: &CleaningConfig,
    cache: &ExtractionCache,
) -> Result<String, String> {
    document_text_for_record(record, config, DocumentTextMode::Original, Some(cache))
        .map(|document| document.text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::corpus::scan_directory;
    use crate::text::speaker_labels::SpeakerLabelForm;

    fn chosen(path: &Path, ranges: &[(usize, usize)]) -> (PathBuf, Replacement) {
        let ranges = ranges
            .iter()
            .map(|&(start, end)| PreparationLineRange { start, end })
            .collect();
        (path.to_path_buf(), Replacement::Lines(ranges))
    }

    fn speakers(path: &Path, names: &[&str]) -> (PathBuf, Replacement) {
        let labels = names
            .iter()
            .map(|name| SpeakerLabel {
                form: SpeakerLabelForm::Colon,
                name: name.to_string(),
            })
            .collect();
        (path.to_path_buf(), Replacement::Labels(labels))
    }

    fn replace(
        root: &Path,
        set: &PreparationExclusionSet,
        replacements: Vec<(PathBuf, Replacement)>,
    ) -> Result<PreparationExclusionSet, String> {
        let records = scan_directory(root).unwrap().files;
        let ids = records
            .iter()
            .map(|record| stable_project_source_id(root, &record.source_path))
            .collect();
        replaced_exclusions(root, &records, &ids, set.clone(), replacements, |record| {
            std::fs::read_to_string(&record.source_path).map_err(|error| error.to_string())
        })
    }

    #[test]
    fn many_texts_at_once_change_as_one_after_another() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let paths: Vec<_> = (0..12)
            .map(|number| {
                let path = root.join(format!("{number}.txt"));
                std::fs::write(&path, format!("notice\nAnn: {number}\nBob: two")).unwrap();
                path
            })
            .collect();
        let changes = |step: usize| {
            paths.iter().enumerate().map(move |(at, path)| match step {
                0 => chosen(path, &[(1, 1), (0, 0)]),
                1 => speakers(path, &["Bob", "Ann", "Bob"]),
                _ if at % 2 == 0 => chosen(path, &[]),
                _ => speakers(path, &[]),
            })
        };
        let (mut at_once, mut in_turn) = Default::default();
        for step in 0..3 {
            at_once = replace(&root, &at_once, changes(step).collect()).unwrap();
            for change in changes(step) {
                in_turn = replace(&root, &in_turn, vec![change]).unwrap();
            }
            assert_eq!(at_once, in_turn);
            assert_eq!(at_once.entries.len(), paths.len());
        }
        let unnamed = replace(&root, &at_once, vec![speakers(&paths[1], &[" "])]);
        assert!(unnamed.unwrap_err().contains("Empty speaker label"));
    }

    #[test]
    fn lines_and_labels_of_a_text_change_apart_and_move_with_it() {
        let root = std::env::temp_dir().join(format!(
            "corpuswright-replace-labels-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let a = root.join("a.txt");
        std::fs::write(&a, "notice\nAnn: one\nBob: two").unwrap();
        let none = PreparationExclusionSet::default();
        let lines = replace(&root, &none, vec![chosen(&a, &[(0, 0)])]).unwrap();
        let both = replace(&root, &lines, vec![speakers(&a, &["Bob", "Ann"])]).unwrap();
        assert_eq!(both.entries.len(), 1);
        assert_eq!(
            (both.entries[0].ranges.len(), both.entries[0].labels.len()),
            (1, 2)
        );
        let labels = replace(&root, &both, vec![chosen(&a, &[])]).unwrap();
        assert_eq!(
            (
                labels.entries[0].ranges.len(),
                labels.entries[0].labels.len()
            ),
            (0, 2)
        );
        assert_eq!(
            replace(&root, &both, vec![speakers(&a, &[])])
                .unwrap()
                .digest(),
            lines.digest()
        );

        let moved = root.join("moved.txt");
        std::fs::rename(&a, &moved).unwrap();
        let after = replace(&root, &both, vec![chosen(&moved, &[(1, 1)])]).unwrap();
        assert_eq!(after.entries.len(), 1);
        assert_eq!(
            after.entries[0].source_id,
            stable_project_source_id(&root, &moved)
        );
        assert_eq!(
            (after.entries[0].ranges.len(), after.entries[0].labels.len()),
            (1, 2)
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn replacing_ranges_changes_only_the_texts_it_names() {
        let root = std::env::temp_dir().join(format!(
            "corpuswright-replace-exclusions-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let (a, b) = (root.join("a.txt"), root.join("b.txt"));
        std::fs::write(&a, "notice\nbody\nfooter").unwrap();
        std::fs::write(&b, "notice\nother body").unwrap();
        let none = PreparationExclusionSet::default();

        let both = replace(
            &root,
            &none,
            vec![chosen(&a, &[(2, 2), (0, 0)]), chosen(&b, &[(0, 0)])],
        )
        .unwrap();
        assert_eq!(both.entries.len(), 2);

        // Naming one text leaves the other as it was; no ranges means no decision.
        let one = replace(&root, &both, vec![chosen(&a, &[])]).unwrap();
        assert_eq!(one.entries.len(), 1);
        assert_eq!(
            one.entries[0].source_id,
            stable_project_source_id(&root, &b)
        );
        assert_eq!(
            replace(&root, &one, vec![chosen(&a, &[(0, 0), (2, 2)])])
                .unwrap()
                .digest(),
            both.digest()
        );

        // A moved text keeps one decision: the new choice takes the place of the old entry.
        let moved = root.join("moved.txt");
        std::fs::rename(&a, &moved).unwrap();
        let after = replace(&root, &both, vec![chosen(&moved, &[(1, 1)])]).unwrap();
        assert_eq!(after.entries.len(), 2);
        assert!(
            after
                .entries
                .iter()
                .all(|entry| entry.source_id != stable_project_source_id(&root, &a))
        );
        assert_eq!(
            replace(&root, &both, vec![chosen(&moved, &[])])
                .unwrap()
                .entries
                .len(),
            1
        );

        for wrong in [
            vec![chosen(&b, &[(0, 0)]), chosen(&b, &[(1, 1)])],
            vec![chosen(&b, &[(1, 2)])],
            vec![chosen(&root.join("absent.txt"), &[(0, 0)])],
        ] {
            assert!(replace(&root, &both, wrong).is_err());
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
