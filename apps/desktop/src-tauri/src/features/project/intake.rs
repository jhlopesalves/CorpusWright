//! Thin Tauri wrapper over `corpuswright_core::project::intake`.
use corpuswright_core::project::intake::{ProjectIntake, inspect_project_intake};

#[tauri::command(async)]
pub(crate) fn inspect_project_intake_command(paths: Vec<String>) -> Result<ProjectIntake, String> {
    inspect_project_intake(paths)
}
