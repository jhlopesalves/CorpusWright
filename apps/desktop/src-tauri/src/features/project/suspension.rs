//! Thin Tauri wrappers over `corpuswright_core::project::suspension`.
use super::{ProjectSourceInventoryState, ProjectSourceRemovalResult};
use corpuswright_core::project::suspension::SuspendedProjectSources;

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
