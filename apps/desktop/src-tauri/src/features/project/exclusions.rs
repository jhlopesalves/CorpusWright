//! Project commands for persistent original-text range decisions.
use crate::features::analysis::{annotation_state::AnnotationBuildState, state::AnalysisState};
use crate::features::concordance::state::{
    ConcordanceCollocationCache, ConcordanceIndexContextState,
};
use crate::features::pdf::state::PdfPageRangeCache;
use crate::features::sources::bind_preparation_project;
use corpuswright_core::corpus::DocumentRecord;
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::preparation::exclusions::project_context::exclusions_file_lock;
use corpuswright_core::preparation::exclusions::{
    PreparationExclusionReport, PreparationExclusionSet, SourceSpeakerLabels, load_exclusions,
    resolve_exclusions,
};
use corpuswright_core::preparation::inspection::{PreparationExclusions, PreparationLineRange};
use corpuswright_core::project::manifest::{
    canonical_or_original, load_project_source_records, project_version_for_root,
    save_project_exclusion_set, validated_project_root,
};
use corpuswright_core::project::sources::{
    ProjectSourceKind, load_project_source_manifest, stable_project_source_id,
};
use corpuswright_core::sources::cache::{
    DocumentTextMode, ExtractionCache, document_text_for_record,
};
use corpuswright_core::text::speaker_labels::SpeakerLabel;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use tauri::{Emitter, Window};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreparationChanged {
    root_path: PathBuf,
    digest: Option<String>,
    project_version: u32,
}

#[tauri::command(async)]
pub(crate) fn read_prepare_exclusions_command(
    root_path: String,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<PreparationExclusionReport, String> {
    read_prepare_exclusions(
        &root_path,
        &cleaning_config,
        &cache,
        bind_preparation_project,
    )
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn replace_prepare_exclusions_command(
    root_path: String,
    exclusions: Vec<PreparationExclusions>,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
    analysis: tauri::State<'_, AnalysisState>,
    annotation: tauri::State<'_, AnnotationBuildState>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    window: Window,
) -> Result<PreparationExclusionReport, String> {
    update_exclusions(
        root_path,
        PreparationDecisionChange::Lines(exclusions),
        cleaning_config,
        &cache,
        &analysis,
        &annotation,
        &page_cache,
        &collocation_cache,
        &index_context,
        &window,
    )
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn clear_prepare_exclusions_command(
    root_path: String,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
    analysis: tauri::State<'_, AnalysisState>,
    annotation: tauri::State<'_, AnnotationBuildState>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    window: Window,
) -> Result<PreparationExclusionReport, String> {
    update_exclusions(
        root_path,
        PreparationDecisionChange::NoLines,
        cleaning_config,
        &cache,
        &analysis,
        &annotation,
        &page_cache,
        &collocation_cache,
        &index_context,
        &window,
    )
}

/// Replace the speaker labels of the given texts that are not counted. The excluded lines stay.
#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn replace_speaker_labels_command(
    root_path: String,
    labels: Vec<SourceSpeakerLabels>,
    cleaning_config: CleaningConfig,
    cache: tauri::State<'_, ExtractionCache>,
    analysis: tauri::State<'_, AnalysisState>,
    annotation: tauri::State<'_, AnnotationBuildState>,
    page_cache: tauri::State<'_, PdfPageRangeCache>,
    collocation_cache: tauri::State<'_, ConcordanceCollocationCache>,
    index_context: tauri::State<'_, ConcordanceIndexContextState>,
    window: Window,
) -> Result<PreparationExclusionReport, String> {
    update_exclusions(
        root_path,
        PreparationDecisionChange::Labels(labels),
        cleaning_config,
        &cache,
        &analysis,
        &annotation,
        &page_cache,
        &collocation_cache,
        &index_context,
        &window,
    )
}

#[allow(clippy::too_many_arguments)]
fn update_exclusions(
    root_path: String,
    decisions: PreparationDecisionChange,
    config: CleaningConfig,
    cache: &ExtractionCache,
    analysis: &AnalysisState,
    annotation: &AnnotationBuildState,
    page_cache: &PdfPageRangeCache,
    collocation_cache: &ConcordanceCollocationCache,
    index_context: &ConcordanceIndexContextState,
    window: &Window,
) -> Result<PreparationExclusionReport, String> {
    let result = update_prepare_exclusions(
        &root_path,
        decisions,
        &config,
        cache,
        bind_preparation_project,
        || {
            analysis.mark_stale();
            annotation.cancel();
            page_cache.clear();
            collocation_cache.clear();
            index_context.cancel();
            index_context.clear();
        },
    )?;
    if result.changed {
        let _ = window.emit(
            "prepare-exclusions-changed",
            PreparationChanged {
                root_path: result.root_path,
                digest: result.digest,
                project_version: result.project_version,
            },
        );
    }
    Ok(result.report)
}

/// What an update changes in the decisions of a project.
pub(crate) enum PreparationDecisionChange {
    Lines(Vec<PreparationExclusions>),
    Labels(Vec<SourceSpeakerLabels>),
    NoLines,
}

/// Outcome of a persistent exclusion or speaker-label update.
pub(crate) struct PreparationUpdateResult {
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

pub(crate) fn read_prepare_exclusions(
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

pub(crate) fn update_prepare_exclusions(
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
            Replacement::Lines(ranges) => set.replace(id, &original, ranges)?,
            Replacement::Labels(labels) => set.replace_labels(id, &original, labels)?,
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
    use corpuswright_core::corpus::scan_directory;
    use corpuswright_core::text::speaker_labels::SpeakerLabelForm;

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
