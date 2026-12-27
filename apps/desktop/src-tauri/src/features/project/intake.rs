//! Read-only source discovery before a project is created.
use corpuswright_core::project::manifest::{canonical_or_original, scan_source_folder};
use corpuswright_core::project::sources::{ProjectSourceKind, kind_for_path};
use corpuswright_core::support::fs;
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::PathBuf;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectIntake {
    files: Vec<PathBuf>,
    folders: Vec<PathBuf>,
    skipped: usize,
}

#[tauri::command(async)]
pub(crate) fn inspect_project_intake_command(paths: Vec<String>) -> Result<ProjectIntake, String> {
    inspect_project_intake(paths)
}

fn inspect_project_intake(paths: Vec<String>) -> Result<ProjectIntake, String> {
    let mut files = BTreeSet::new();
    let mut skipped = 0;
    let roots: BTreeSet<_> = paths
        .into_iter()
        .map(PathBuf::from)
        .map(canonical_or_original)
        .collect();
    let folders: BTreeSet<_> = roots
        .iter()
        .filter(|path| fs::is_dir(path))
        .cloned()
        .collect();
    for path in roots {
        // An explicitly selected descendant is already covered by its selected ancestor.
        if folders
            .iter()
            .any(|folder| folder != &path && path.starts_with(folder))
        {
            continue;
        }
        if fs::is_dir(&path) {
            let report = scan_source_folder(&path.to_string_lossy())?;
            skipped += report.files_ignored;
            for record in report.files {
                if record
                    .relative_path
                    .components()
                    .any(|component| component.as_os_str().to_string_lossy().starts_with('.'))
                {
                    skipped += 1;
                } else {
                    files.insert(record.source_path);
                }
            }
        } else if fs::is_file(&path) && kind_for_path(&path) != ProjectSourceKind::Unknown {
            files.insert(path);
        } else {
            skipped += 1;
        }
    }
    Ok(ProjectIntake {
        files: files.into_iter().collect(),
        folders: folders.into_iter().collect(),
        skipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intake_discovers_without_creating_or_extracting() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "corpuswright-intake-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(root.join("group")).unwrap();
        std::fs::write(root.join("group/a.txt"), "hello").unwrap();
        std::fs::write(root.join("invalid.pdf"), "not a PDF").unwrap();
        std::fs::write(root.join("ignore.bin"), "ignored").unwrap();
        let report = inspect_project_intake_command(vec![
            root.to_string_lossy().into_owned(),
            root.join("group/a.txt").to_string_lossy().into_owned(),
        ])
        .unwrap();
        assert_eq!(report.files.len(), 2);
        assert_eq!(report.folders.len(), 1);
        assert_eq!(report.skipped, 1);
        assert!(!root.join(".corpuswright").exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
