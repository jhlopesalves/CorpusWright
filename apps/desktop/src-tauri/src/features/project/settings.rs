//! Thin Tauri wrappers over `corpuswright_core::project::settings`.
use corpuswright_core::preparation::cleaning::CleaningConfig;

#[tauri::command(async)]
pub(crate) fn read_prepare_settings_command(
    root_path: String,
) -> Result<Option<CleaningConfig>, String> {
    corpuswright_core::project::settings::read_prepare_settings(&root_path)
}

#[tauri::command(async)]
pub(crate) fn save_prepare_settings_command(
    root_path: String,
    cleaning_config: CleaningConfig,
) -> Result<(), String> {
    corpuswright_core::project::settings::save_prepare_settings(&root_path, cleaning_config)
}
