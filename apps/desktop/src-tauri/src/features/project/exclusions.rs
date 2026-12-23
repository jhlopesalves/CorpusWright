//! Project commands for persistent original-text range decisions.
use super::{
    canonical_or_original, load_project_source_records, project_version_for_root,
    save_project_exclusion_set, validated_project_root,
};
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
    PreparationExclusionReport, load_exclusions, resolve_exclusions,
};
use corpuswright_core::preparation::inspection::PreparationExclusions;
use corpuswright_core::project::sources::{
    ProjectSourceKind, load_project_source_manifest, stable_project_source_id,
};
use corpuswright_core::sources::cache::{
    DocumentTextMode, ExtractionCache, document_text_for_record,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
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
    let root = validated_project_root(&root_path)?;
    let records = load_project_source_records(root_path)?.files;
    bind_preparation_project(&root, &records, &cache)?;
    cache.preparation_report(&cleaning_config)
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
        Some(exclusions),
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
        None,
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
    replacements: Option<Vec<PreparationExclusions>>,
    config: CleaningConfig,
    cache: &ExtractionCache,
    analysis: &AnalysisState,
    annotation: &AnnotationBuildState,
    page_cache: &PdfPageRangeCache,
    collocation_cache: &ConcordanceCollocationCache,
    index_context: &ConcordanceIndexContextState,
    window: &Window,
) -> Result<PreparationExclusionReport, String> {
    let root = validated_project_root(&root_path)?;
    let records = load_project_source_records(root_path)?.files;
    bind_preparation_project(&root, &records, cache)?;
    let (old_digest, new_digest, version) = {
        let version = project_version_for_root(&root)?;
        let _guard = exclusions_file_lock()?;
        let mut set = load_exclusions(&root, version >= 3)?;
        let old_digest = set.digest();
        if config.prepare_exclusions_digest != old_digest {
            return Err("Preparation exclusions changed. Read the current exclusions before replacing or clearing them.".into());
        }
        match replacements {
            Some(replacements) => {
                let inventory = load_project_source_manifest(&root)?;
                let ids = inventory
                    .sources
                    .iter()
                    .filter(|source| source.kind != ProjectSourceKind::Unknown)
                    .map(|source| source.id.clone())
                    .collect();
                let resolved = resolve_exclusions(&root, &records, &ids, &set, |record| {
                    original_text(record, &config, cache)
                })?;
                let mut seen = BTreeSet::new();
                let mut entries: BTreeMap<_, _> = std::mem::take(&mut set.entries)
                    .into_iter()
                    .map(|entry| (entry.source_id.clone(), entry))
                    .collect();
                let by_path: BTreeMap<_, _> = records
                    .iter()
                    .map(|record| (canonical_or_original(record.source_path.clone()), record))
                    .collect();
                for replacement in replacements {
                    let path = canonical_or_original(replacement.source_path);
                    if !seen.insert(path.clone()) {
                        return Err(
                            "A text occurs more than once in the exclusion replacement request."
                                .into(),
                        );
                    }
                    let id = stable_project_source_id(&root, &path);
                    if let Some(old_entry) = resolved.entry_for(&path) {
                        entries.remove(&old_entry.source_id);
                    }
                    if replacement.ranges.is_empty() {
                        entries.remove(&id);
                        continue;
                    }
                    let record = by_path.get(&path).ok_or_else(|| {
                        format!("Text is not registered in this project: {}", path.display())
                    })?;
                    let original = original_text(record, &config, cache)?;
                    let mut replacement_set = corpuswright_core::preparation::exclusions::PreparationExclusionSet::default();
                    replacement_set.replace(id.clone(), &original, replacement.ranges)?;
                    entries.insert(
                        id,
                        replacement_set
                            .entries
                            .pop()
                            .expect("non-empty validated replacement"),
                    );
                }
                set.entries = entries.into_values().collect();
                set.canonicalise()?;
            }
            None => set.entries.clear(),
        }
        let new_digest = set.digest();
        let version = if old_digest != new_digest {
            save_project_exclusion_set(&root, &set)?
        } else {
            version
        };
        (old_digest, new_digest, version)
    };
    if old_digest != new_digest {
        analysis.mark_stale();
        annotation.cancel();
        page_cache.clear();
        collocation_cache.clear();
        index_context.cancel();
        index_context.clear();
    }
    bind_preparation_project(&root, &records, cache)?;
    if old_digest != new_digest {
        let _ = window.emit(
            "prepare-exclusions-changed",
            PreparationChanged {
                root_path: root,
                digest: new_digest,
                project_version: version,
            },
        );
    }
    cache.preparation_report(&config)
}

fn original_text(
    record: &DocumentRecord,
    config: &CleaningConfig,
    cache: &ExtractionCache,
) -> Result<String, String> {
    document_text_for_record(record, config, DocumentTextMode::Original, Some(cache))
        .map(|document| document.text)
}
