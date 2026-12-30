//! Source classification is stored separately from extraction metadata so opening Files cannot
//! change a project's extracted texts or its analysis identity.

use super::sources::PROJECT_METADATA_DIR;
#[cfg(feature = "native-extraction")]
use super::sources::{ProjectSource, ProjectSourceKind};
#[cfg(feature = "native-extraction")]
use crate::sources::pdf::recognition::recognise_pdf;
use crate::sources::pdf::recognition::{FileRecognition, PdfKind};
#[cfg(feature = "native-extraction")]
use crate::support::cancellation::CancellationToken;
use crate::support::fs;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct RecognisedSource {
    pub source_id: String,
    pub recognition: FileRecognition,
}

fn recognition_path(root: &Path, source_id: &str) -> PathBuf {
    let id = format!("{:x}", Sha256::digest(source_id.as_bytes()));
    root.join(PROJECT_METADATA_DIR)
        .join("file-recognition")
        .join(format!("{id}.json"))
}

pub fn load_source_recognition(
    root: &Path,
    source_id: &str,
) -> Result<Option<FileRecognition>, String> {
    let path = recognition_path(root, source_id);
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice::<RecognisedSource>(&bytes)
            .map_err(|error| format!("Invalid source recognition: {error}"))
            .and_then(|record| {
                if record.source_id == source_id {
                    Ok(Some(record.recognition))
                } else {
                    Err("Source recognition identifier does not match.".to_owned())
                }
            }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not read source recognition: {error}")),
    }
}

fn save_source_recognition(root: &Path, record: &RecognisedSource) -> Result<(), String> {
    let path = recognition_path(root, &record.source_id);
    fs::create_dir_all(path.parent().unwrap()).map_err(|error| error.to_string())?;
    let bytes = serde_json::to_vec(record).map_err(|error| error.to_string())?;
    crate::preparation::exclusions::atomic_write(&path, &bytes)
}

/// Retains completed classifications, even if a subsequent file is cancelled.
/// Extraction routes, status, timestamps and caches are not touched.
#[cfg(feature = "native-extraction")]
pub fn recognise_project_sources(
    root: &Path,
    sources: &[ProjectSource],
    cancel: &CancellationToken,
    mut progress: impl FnMut(usize, usize, usize, usize),
    mut completed: impl FnMut(&RecognisedSource),
) -> Result<Vec<RecognisedSource>, String> {
    let pdfs: Vec<_> = sources
        .iter()
        .filter(|source| source.kind == ProjectSourceKind::Pdf)
        .collect();
    let mut results = Vec::with_capacity(pdfs.len());
    for (index, source) in pdfs.iter().enumerate() {
        cancel.check().map_err(|error| error.to_string())?;
        let previous = load_source_recognition(root, &source.id)?;
        let path = root.join(&source.path);
        let recognition = recognise_pdf(&path, previous.as_ref(), cancel, |page, pages| {
            progress(index, pdfs.len(), page, pages);
        })
        .map_err(|error| error.to_string())?;
        cancel.check().map_err(|error| error.to_string())?;
        let changed = previous.as_ref() != Some(&recognition);
        let result = RecognisedSource {
            source_id: source.id.clone(),
            recognition,
        };
        if changed {
            save_source_recognition(root, &result)?;
        }
        completed(&result);
        results.push(result);
        progress(index + 1, pdfs.len(), 0, 0);
    }
    Ok(results)
}

/// Overrides the batch without changing the measured answer, or restores the measured batch.
pub fn move_recognised_source(
    root: &Path,
    source_id: &str,
    moved_to: Option<PdfKind>,
) -> Result<RecognisedSource, String> {
    let mut recognition = load_source_recognition(root, source_id)?
        .ok_or_else(|| "Source has not been recognised.".to_string())?;
    if recognition.measured.kind == PdfKind::Unreadable {
        return Err("Unreadable files cannot be moved.".to_owned());
    }
    if moved_to == Some(PdfKind::Unreadable) {
        return Err("Files cannot be moved to Unreadable.".to_owned());
    }
    recognition.moved_to = moved_to;
    let result = RecognisedSource {
        source_id: source_id.to_string(),
        recognition,
    };
    save_source_recognition(root, &result)?;
    Ok(result)
}

#[cfg(all(test, feature = "native-extraction"))]
mod tests {
    use super::*;
    use crate::project::sources::{
        ProjectSourceManifest, load_project_source_manifest, save_project_source_manifest,
        source_manifest_path,
    };
    use corpuswright_test_support::{RecognitionFixturePage, recognition_pdf_bytes};

    #[test]
    fn opening_files_preserves_existing_inventory_and_persists_a_manual_move() {
        if !crate::sources::pdf::ocr::pdfium_available() {
            eprintln!("skipping PDFium-dependent recognition test: library unavailable");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join("invented.pdf");
        std::fs::write(
            &path,
            recognition_pdf_bytes(&[RecognitionFixturePage::OneColumn]).unwrap(),
        )
        .unwrap();
        let old:ProjectSourceManifest=serde_json::from_value(serde_json::json!({
            "version":1,"sources":[{
                "id":"old-source","path":path,"file_name":"invented.pdf","extension":"pdf",
                "kind":"pdf","status":"processed","reason_codes":[],"extraction_route":"embedded_text",
                "pdf_profile":"standard","ocr_quality":null,"added_at":"2026-01-01T00:00:00Z",
                "last_checked_at":"2026-01-01T00:00:00Z","last_processed_at":"2026-01-01T00:00:00Z"
            }]
        })).unwrap();
        save_project_source_manifest(root, &old).unwrap();
        let before = std::fs::read(source_manifest_path(root)).unwrap();
        assert!(
            load_source_recognition(root, "old-source")
                .unwrap()
                .is_none()
        );
        let cancel = CancellationToken::new();
        let first = recognise_project_sources(root, &old.sources, &cancel, |_, _, _, _| {}, |_| {})
            .unwrap();
        assert_eq!(first[0].recognition.measured.kind, PdfKind::Digital1);
        move_recognised_source(root, "old-source", Some(PdfKind::NotCertain)).unwrap();
        let reopened = load_project_source_manifest(root).unwrap();
        let second =
            recognise_project_sources(root, &reopened.sources, &cancel, |_, _, _, _| {}, |_| {})
                .unwrap();
        assert_eq!(second[0].recognition.moved_to, Some(PdfKind::NotCertain));
        assert_eq!(
            first[0].recognition.measured,
            second[0].recognition.measured
        );
        assert_eq!(old, reopened);
        assert_eq!(before, std::fs::read(source_manifest_path(root)).unwrap());
    }
}
