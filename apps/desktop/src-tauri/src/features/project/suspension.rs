//! An intentional removal must not be interpreted as a relocation by checksum.

use super::{ProjectSourceInventoryState, ProjectSourceRemovalResult};
use corpuswright_core::preparation::exclusions::{
    StoredPreparationExclusion, load_exclusions, project_context::exclusions_file_lock,
    save_exclusions,
};
use corpuswright_core::project::manifest::{project_version_for_root, validated_project_root};
use corpuswright_core::project::sources::{
    ProjectSource, load_project_source_manifest, project_source_matches_query, source_manifest_path,
};
use corpuswright_core::support::fs;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Default)]
struct History {
    root: PathBuf,
    session: String,
    removed: HashMap<String, (ProjectSource, Option<StoredPreparationExclusion>)>,
}

/// Session-scoped history of temporarily removed project sources and their decisions.
#[derive(Default)]
pub(crate) struct SuspendedProjectSources(Mutex<History>);

impl SuspendedProjectSources {
    pub(crate) fn clear(&self) {
        *self.0.lock().unwrap_or_else(|err| err.into_inner()) = History::default();
    }

    pub(crate) fn update(
        &self,
        root: &Path,
        session: String,
        inventory: &ProjectSourceInventoryState,
        remove: Option<&dyn Fn(&ProjectSource) -> bool>,
    ) -> Result<ProjectSourceRemovalResult, String> {
        let mut history = self.0.lock().map_err(|_| "Text restoration unavailable.")?;
        if history.root != root || history.session != session {
            if remove.is_none() {
                return Err("The project has changed.".into());
            }
            *history = History {
                root: root.into(),
                session,
                ..History::default()
            };
        }
        let required = project_version_for_root(root)? >= 3;
        let _guard = exclusions_file_lock()?;
        let mut manifest = load_project_source_manifest(root)?;
        let original = load_exclusions(root, required)?;
        let mut active = original.clone();
        let mut removed = history.removed.clone();
        let existing = manifest
            .sources
            .iter()
            .map(|s| s.id.clone())
            .collect::<HashSet<_>>();
        // An explicit reimport supersedes the old handling for that source.
        removed.retain(|id, _| !existing.contains(id));
        if let Some(selected) = remove {
            manifest.sources.retain(|source| {
                if !selected(source) {
                    return true;
                }
                removed.insert(source.id.clone(), (source.clone(), None));
                false
            });
            active.entries.retain(|entry| {
                if let Some((_, decision)) = removed.get_mut(&entry.source_id) {
                    *decision = Some(entry.clone());
                    false
                } else {
                    true
                }
            });
        } else {
            for (_, (source, decision)) in removed.drain() {
                manifest.sources.push(source);
                if let Some(entry) = decision {
                    // Keep the original hash. A changed file must remain pending.
                    active.entries.push(entry);
                }
            }
            active.canonicalise()?;
        }
        let bytes = serde_json::to_vec_pretty(&manifest).map_err(|err| err.to_string())?;
        if active != original {
            save_exclusions(root, &active)?;
        }
        if let Err(error) = fs::atomic_write(&source_manifest_path(root), &bytes) {
            if active != original {
                save_exclusions(root, &original)?;
            }
            return Err(error);
        }
        inventory.replace(root, manifest);
        history.removed = removed;
        Ok(ProjectSourceRemovalResult {
            removed_count: history.removed.len(),
            digest: active.digest(),
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn remove_selection(
        &self,
        root_path: &str,
        session: String,
        all_matching: bool,
        query: String,
        ids: Vec<String>,
        excluded_ids: Vec<String>,
        inventory: &ProjectSourceInventoryState,
    ) -> Result<ProjectSourceRemovalResult, String> {
        let query = query.trim().to_lowercase();
        let ids: HashSet<_> = ids.into_iter().collect();
        let excluded: HashSet<_> = excluded_ids.into_iter().collect();
        self.update(
            &validated_project_root(root_path)?,
            session,
            inventory,
            Some(&|source| {
                if all_matching {
                    !excluded.contains(&source.id) && project_source_matches_query(source, &query)
                } else {
                    ids.contains(&source.id)
                }
            }),
        )
    }

    pub(crate) fn restore(
        &self,
        root_path: &str,
        session: String,
        inventory: &ProjectSourceInventoryState,
    ) -> Result<ProjectSourceRemovalResult, String> {
        self.update(
            &validated_project_root(root_path)?,
            session,
            inventory,
            None,
        )
    }
}

#[derive(Default)]
pub(crate) struct Suspended(pub(super) SuspendedProjectSources);

impl Suspended {
    pub(crate) fn clear(&self) {
        self.0.clear();
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub(crate) fn remove_project_source_selection_command(
    root_path: String,
    session: String,
    all_matching: bool,
    query: String,
    ids: Vec<String>,
    excluded_ids: Vec<String>,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
    suspended: tauri::State<'_, Suspended>,
) -> Result<ProjectSourceRemovalResult, String> {
    suspended.0.remove_selection(
        &root_path,
        session,
        all_matching,
        query,
        ids,
        excluded_ids,
        &inventory,
    )
}

#[tauri::command(async)]
pub(crate) fn restore_project_sources_command(
    root_path: String,
    session: String,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
    suspended: tauri::State<'_, Suspended>,
) -> Result<ProjectSourceRemovalResult, String> {
    suspended.0.restore(&root_path, session, &inventory)
}
