//! Files of cleaning settings that a person chooses and keeps, as `.json`.
//!
//! The checks are defence in depth, and not a complete sandbox: the person still chooses the path,
//! and a caller that took the place of the interface could name any `.json` file of theirs.

use crate::support::fs;
use std::path::Path;

const MOST_BYTES: u64 = 1_048_576; // 1 MB

fn is_json_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
}

/// Reads a settings file: a regular `.json` file of at most 1 MB, with valid JSON in it.
pub fn read_settings_file(path: &Path) -> Result<String, String> {
    if !is_json_path(path) {
        return Err("Only .json config files are supported.".to_string());
    }
    let metadata = fs::metadata(path).map_err(|error| format!("Cannot access file: {error}"))?;
    if !metadata.is_file {
        return Err("Path is not a regular file.".to_string());
    }
    if metadata.len > MOST_BYTES {
        return Err(format!(
            "File exceeds {} MB size limit.",
            MOST_BYTES / 1_048_576
        ));
    }
    let content = fs::read_to_string(path).map_err(|error| format!("Cannot read file: {error}"))?;
    serde_json::from_str::<serde_json::Value>(&content)
        .map_err(|error| format!("File is not valid JSON: {error}"))?;
    Ok(content)
}

/// Writes a settings file, with the checks of the reading.
pub fn write_settings_file(path: &Path, content: &str) -> Result<(), String> {
    if !is_json_path(path) {
        return Err("Only .json config files are supported.".to_string());
    }
    if content.len() as u64 > MOST_BYTES {
        return Err(format!(
            "Config exceeds {} MB size limit.",
            MOST_BYTES / 1_048_576
        ));
    }
    serde_json::from_str::<serde_json::Value>(content)
        .map_err(|error| format!("Content is not valid JSON: {error}"))?;
    fs::write(path, content.as_bytes()).map_err(|error| format!("Cannot write file: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_it_writes_and_refuses_the_rest() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("settings.JSON");
        write_settings_file(&path, "{\"lowercase\": true}").unwrap();
        assert_eq!(read_settings_file(&path).unwrap(), "{\"lowercase\": true}");

        assert_eq!(
            write_settings_file(&folder.path().join("settings.txt"), "{}").unwrap_err(),
            "Only .json config files are supported."
        );
        assert!(
            write_settings_file(&path, "{")
                .unwrap_err()
                .starts_with("Content is not valid JSON")
        );
        std::fs::write(&path, "no json").unwrap();
        assert!(
            read_settings_file(&path)
                .unwrap_err()
                .starts_with("File is not valid JSON")
        );
        std::fs::write(&path, vec![b' '; MOST_BYTES as usize + 1]).unwrap();
        assert_eq!(
            read_settings_file(&path).unwrap_err(),
            "File exceeds 1 MB size limit."
        );
        let sub = folder.path().join("folder.json");
        std::fs::create_dir(&sub).unwrap();
        assert_eq!(
            read_settings_file(&sub).unwrap_err(),
            "Path is not a regular file."
        );
    }
}
