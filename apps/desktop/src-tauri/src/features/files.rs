use corpuswright_core::preparation::settings_file::{read_settings_file, write_settings_file};
use std::path::{Path, PathBuf};

/// Reads a settings file that the person chose.
#[tauri::command(async)]
pub(crate) fn read_config_file_command(path: String) -> Result<String, String> {
    read_settings_file(Path::new(&path))
}

/// Writes a settings file where the person chose.
#[tauri::command(async)]
pub(crate) fn save_config_file_command(path: String, content: String) -> Result<(), String> {
    write_settings_file(Path::new(&path), &content)
}

#[tauri::command(async)]
pub(crate) fn save_svg_file_command(path: String, content: String) -> Result<(), String> {
    let path_buf = PathBuf::from(&path);
    let is_svg = path_buf
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("svg"));
    if !is_svg {
        return Err("Only .svg files are supported.".to_string());
    }
    if !content.trim_start().starts_with("<svg") {
        return Err("SVG content must have an <svg> root element.".to_string());
    }
    std::fs::write(&path_buf, content).map_err(|error| format!("Cannot write SVG file: {error}"))
}

#[tauri::command(async)]
pub(crate) fn make_result_file_command(
    file: corpuswright_core::result_export::ResultFile,
    format: String,
) -> Result<tauri::ipc::Response, String> {
    corpuswright_core::result_export::write_result(&file, &format).map(tauri::ipc::Response::new)
}

#[tauri::command(async)]
pub(crate) fn save_result_bytes_command(path: String, bytes: Vec<u8>) -> Result<(), String> {
    corpuswright_core::preparation::exclusions::atomic_write(Path::new(&path), &bytes)
}
