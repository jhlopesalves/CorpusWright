//! Versioned, project-local cleaning settings. Exclusions have their own sidecar.
use super::{PROJECT_DIR, validated_project_root};
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::support::fs;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const SETTINGS_FILE: &str = "prepare-settings.json";
const SETTINGS_VERSION: u32 = 1;

#[derive(Deserialize)]
struct SettingsVersion {
    version: u32,
}

#[derive(Deserialize, Serialize)]
struct PrepareSettings {
    version: u32,
    cleaning_config: CleaningConfig,
}

fn settings_path(root: &Path) -> PathBuf {
    root.join(PROJECT_DIR).join(SETTINGS_FILE)
}

pub(super) fn load_prepare_settings(root: &Path) -> Result<Option<CleaningConfig>, String> {
    let path = settings_path(root);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not read preparation settings: {error}")),
    };
    let damaged = |error| {
        format!(
            "Preparation settings are damaged ({}): {error}",
            path.display()
        )
    };
    let version: SettingsVersion = serde_json::from_slice(&bytes).map_err(damaged)?;
    if version.version != SETTINGS_VERSION {
        return Err(format!(
            "Unsupported preparation settings version: {}. This build supports version {}.",
            version.version, SETTINGS_VERSION
        ));
    }
    let mut settings: PrepareSettings = serde_json::from_slice(&bytes).map_err(damaged)?;
    settings.cleaning_config.prepare_exclusions_digest = None;
    Ok(Some(settings.cleaning_config))
}

#[tauri::command(async)]
pub(crate) fn read_prepare_settings_command(
    root_path: String,
) -> Result<Option<CleaningConfig>, String> {
    read_prepare_settings(&root_path)
}

fn read_prepare_settings(root_path: &str) -> Result<Option<CleaningConfig>, String> {
    load_prepare_settings(&validated_project_root(root_path)?)
}

#[tauri::command(async)]
pub(crate) fn save_prepare_settings_command(
    root_path: String,
    cleaning_config: CleaningConfig,
) -> Result<(), String> {
    save_prepare_settings(&root_path, cleaning_config)
}

fn save_prepare_settings(
    root_path: &str,
    mut cleaning_config: CleaningConfig,
) -> Result<(), String> {
    let root = validated_project_root(root_path)?;
    // An existing damaged or unsupported settings file must never be replaced.
    load_prepare_settings(&root)?;
    cleaning_config.prepare_exclusions_digest = None;
    let bytes = serde_json::to_vec_pretty(&PrepareSettings {
        version: SETTINGS_VERSION,
        cleaning_config,
    })
    .map_err(|error| format!("Could not serialise preparation settings: {error}"))?;
    fs::atomic_write(&settings_path(&root), &bytes)
}
