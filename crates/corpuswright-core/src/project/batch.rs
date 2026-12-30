//! Persistent intake decisions separate from the extraction route of the
//! currently committed text.

use super::{
    recognition::{RecognisedSource, load_source_recognition, move_recognised_source},
    sources::*,
};
use crate::preparation::{
    cleaning::PdfOcrQuality,
    exclusions::{
        StoredPreparationExclusion, load_exclusions, project_context::exclusions_file_lock,
        save_exclusions,
    },
};
use crate::sources::pdf::recognition::PdfKind;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};
use ts_rs::TS;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileIntakeDecision {
    pub awaiting_extraction: bool,
    pub set_aside: bool,
    pub accepted_profile: Option<ProjectSourcePdfProfile>,
    pub suspended_exclusion: Option<StoredPreparationExclusion>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileRegistration {
    pub added_count: usize,
    pub duplicate_count: usize,
    pub ignored_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileExtractionPlan {
    pub source: ProjectSource,
    pub profile: Option<ProjectSourcePdfProfile>,
}

pub fn register_files(root: &Path, paths: Vec<PathBuf>) -> Result<FileRegistration, String> {
    let mut manifest = load_project_source_manifest(root)?;
    let mut ids: HashSet<_> = manifest.sources.iter().map(|s| s.id.clone()).collect();
    let mut result = FileRegistration {
        added_count: 0,
        duplicate_count: 0,
        ignored_count: 0,
    };
    for path in paths {
        let path = source_path_for_storage(root, &path);
        if kind_for_path(&path) == ProjectSourceKind::Unknown {
            result.ignored_count += 1;
            continue;
        }
        let id = stable_project_source_id(root, &path);
        if !ids.insert(id.clone()) {
            result.duplicate_count += 1;
            continue;
        }
        let mut source = new_project_source(id, path);
        if source.kind != ProjectSourceKind::Pdf {
            preflight_project_source(&mut source)
        }
        source.file_intake = Some(FileIntakeDecision {
            awaiting_extraction: true,
            ..Default::default()
        });
        manifest.sources.push(source);
        result.added_count += 1;
    }
    manifest.sources.sort_by(|a, b| a.path.cmp(&b.path));
    save_project_source_manifest(root, &manifest)?;
    Ok(result)
}

fn effective_kind(root: &Path, source: &ProjectSource) -> Result<Option<PdfKind>, String> {
    Ok(load_source_recognition(root, &source.id)?.map(|r| {
        if r.measured.kind == PdfKind::Unreadable {
            PdfKind::Unreadable
        } else {
            r.moved_to.unwrap_or(r.measured.kind)
        }
    }))
}

fn valid_method(kind: PdfKind, profile: ProjectSourcePdfProfile) -> bool {
    use PdfKind::*;
    use ProjectSourcePdfProfile::{ByPageOrigin, ForceOcr, Standard};
    match kind {
        Digital1 | Digital2 | ScanText | Damaged => matches!(profile, Standard | ForceOcr),
        ScanNone => profile == ForceOcr,
        Mixed => profile == ByPageOrigin,
        NotCertain | Unreadable => false,
    }
}

/// Accepting a method does not replace the extracted text or its route.
pub fn accept_file_batch(
    root: &Path,
    ids: &[String],
    profile: ProjectSourcePdfProfile,
) -> Result<(), String> {
    let mut manifest = load_project_source_manifest(root)?;
    let ids: HashSet<_> = ids.iter().collect();
    if manifest
        .sources
        .iter()
        .filter(|s| ids.contains(&s.id))
        .count()
        != ids.len()
    {
        return Err("File selection changed.".to_owned());
    }
    for source in manifest.sources.iter_mut().filter(|s| ids.contains(&s.id)) {
        let kind = effective_kind(root, source)?
            .ok_or_else(|| "File has not been recognised.".to_owned())?;
        if !valid_method(kind, profile) {
            return Err("Method is not available for this batch.".to_owned());
        }
        let state = source.file_intake.get_or_insert_with(Default::default);
        if state.set_aside {
            return Err("File is set aside.".to_owned());
        }
        state.accepted_profile = Some(profile);
    }
    save_project_source_manifest(root, &manifest)
}

/// Changing the batch keeps the previous extracted text but requires a new
/// acceptance decision for the destination batch.
pub fn move_file_batch(
    root: &Path,
    source_id: &str,
    moved_to: Option<PdfKind>,
) -> Result<RecognisedSource, String> {
    let mut manifest = load_project_source_manifest(root)?;
    let source = manifest
        .sources
        .iter_mut()
        .find(|s| s.id == source_id)
        .ok_or_else(|| "File is not in the project.".to_owned())?;
    let previous = load_source_recognition(root, source_id)?
        .ok_or_else(|| "File has not been recognised.".to_owned())?;
    let result = move_recognised_source(root, source_id, moved_to)?;
    if previous.moved_to != moved_to {
        if let Some(state) = &mut source.file_intake {
            state.accepted_profile = None;
        }
        if let Err(error) = save_project_source_manifest(root, &manifest) {
            move_recognised_source(root, source_id, previous.moved_to)?;
            return Err(error);
        }
    }
    Ok(result)
}

/// A checked batch receiving an unaccepted source is not extractable until
/// the same method has been chosen for every pending source in that batch.
pub fn plan_file_extraction(root: &Path) -> Result<Vec<FileExtractionPlan>, String> {
    let manifest = load_project_source_manifest(root)?;
    let mut groups: HashMap<PdfKind, Vec<ProjectSource>> = HashMap::new();
    let mut plain = Vec::new();
    for source in manifest.sources {
        if source.file_intake.as_ref().is_some_and(|d| d.set_aside)
            || source.kind == ProjectSourceKind::Unknown
        {
            continue;
        }
        let pending = source
            .file_intake
            .as_ref()
            .is_some_and(|d| d.awaiting_extraction);
        if source.kind != ProjectSourceKind::Pdf {
            if pending && source.status != ProjectSourceStatus::Failed {
                plain.push(FileExtractionPlan {
                    source,
                    profile: None,
                })
            }
            continue;
        }
        let Some(kind) = effective_kind(root, &source)? else {
            continue;
        };
        if matches!(kind, PdfKind::NotCertain | PdfKind::Unreadable) {
            continue;
        }
        groups.entry(kind).or_default().push(source);
    }
    for (kind, group) in groups {
        let chosen = |s: &ProjectSource| {
            s.file_intake
                .as_ref()
                .and_then(|d| d.accepted_profile)
                .filter(|&p| valid_method(kind, p))
        };
        let explicit = group.iter().any(|s| chosen(s).is_some());
        // A previously extracted file moved into an explicitly checked batch
        // does not lose its text, but the destination must be checked again.
        if explicit {
            let mut moved_without_acceptance = false;
            for source in &group {
                if chosen(source).is_none()
                    && load_source_recognition(root, &source.id)?
                        .is_some_and(|r| r.moved_to.is_some())
                {
                    moved_without_acceptance = true;
                    break;
                }
            }
            if moved_without_acceptance {
                continue;
            }
        }
        let mut pending = Vec::new();
        for source in group {
            let accepted = chosen(&source);
            let profile = accepted.or_else(|| {
                (!explicit && kind == PdfKind::Digital1)
                    .then_some(ProjectSourcePdfProfile::Standard)
            });
            let current = source.pdf_profile.unwrap_or(match source.extraction_route {
                ProjectSourceExtractionRoute::ForceOcr
                | ProjectSourceExtractionRoute::OcrIfNeeded
                | ProjectSourceExtractionRoute::OcrRequired => ProjectSourcePdfProfile::ForceOcr,
                ProjectSourceExtractionRoute::ByPageOrigin => ProjectSourcePdfProfile::ByPageOrigin,
                _ => ProjectSourcePdfProfile::Standard,
            });
            let changed = accepted.is_some_and(|p| p != current);
            if source
                .file_intake
                .as_ref()
                .is_some_and(|d| d.awaiting_extraction)
                || changed
            {
                pending.push((source, profile));
            }
        }
        let Some(profile) = pending.first().and_then(|(_, profile)| *profile) else {
            continue;
        };
        if pending.iter().all(|(_, p)| *p == Some(profile)) {
            plain.extend(
                pending
                    .into_iter()
                    .map(|(source, profile)| FileExtractionPlan { source, profile }),
            );
        }
    }
    plain.sort_by(|a, b| a.source.path.cmp(&b.source.path));
    Ok(plain)
}

/// The completed text now owns the chosen route; previous exclusions retain
/// their original checksums, so changed extractions cannot silently reuse ranges.
pub fn complete_file_extraction(
    root: &Path,
    source_id: &str,
    profile: Option<ProjectSourcePdfProfile>,
    reasons: Vec<String>,
) -> Result<(), String> {
    let mut manifest = load_project_source_manifest(root)?;
    mark_file_extracted(&mut manifest, source_id, profile, reasons)?;
    save_project_source_manifest(root, &manifest)
}

fn mark_file_extracted(
    manifest: &mut ProjectSourceManifest,
    source_id: &str,
    profile: Option<ProjectSourcePdfProfile>,
    reasons: Vec<String>,
) -> Result<(), String> {
    let source = manifest
        .sources
        .iter_mut()
        .find(|s| s.id == source_id)
        .ok_or_else(|| "File is no longer in the project.".to_owned())?;
    if source
        .file_intake
        .as_ref()
        .is_some_and(|state| state.set_aside)
    {
        return Err("File was set aside.".to_owned());
    }
    if let Some(profile) = profile {
        source.pdf_profile = Some(profile);
        source.extraction_route = profile.extraction_route();
        source.ocr_quality = Some(PdfOcrQuality::Balanced);
    }
    if !reasons.is_empty() {
        source.status = ProjectSourceStatus::TextExtractedWithWarnings
    } else {
        source.status = ProjectSourceStatus::TextExtracted
    }
    source.reason_codes = reasons;
    source.last_checked_at = Some(current_timestamp());
    let state = source.file_intake.get_or_insert_with(Default::default);
    state.awaiting_extraction = false;
    state.accepted_profile = profile;
    Ok(())
}

/// A non-PDF reading tied to the source bytes that were read. The browser
/// commits these readings together after work has completed.
pub struct PortableFileReading {
    id: String,
    path: PathBuf,
    digest: String,
    reasons: Vec<String>,
}

pub fn read_portable_file(
    item: &FileExtractionPlan,
    config: &crate::CleaningConfig,
    cache: &crate::sources::cache::ExtractionCache,
) -> Result<PortableFileReading, String> {
    if item.profile.is_some() || item.source.kind == ProjectSourceKind::Pdf {
        return Err("PDF files are supported in the desktop application.".into());
    }
    let record = crate::corpus::load_files(vec![item.source.path.clone()])
        .map_err(|e| format!("{e:?}"))?
        .files
        .into_iter()
        .next()
        .ok_or_else(|| "File could not be opened.".to_owned())?;
    let (entry, digest) = cache
        .get_or_extract_identified(&record, None, config)
        .map_err(|e| e.to_string())?;
    Ok(PortableFileReading {
        id: item.source.id.clone(),
        path: record.source_path,
        digest,
        reasons: extraction_reason_codes_for_warnings(&entry.warnings),
    })
}

/// Publish only verified supported readings, and leave cancelled work untouched.
pub fn complete_portable_file_readings(
    root: &Path,
    readings: Vec<PortableFileReading>,
    mut summary: FileExtractionSummary,
) -> Result<FileExtractionSummary, String> {
    let mut manifest = load_project_source_manifest(root)?;
    for reading in readings {
        let outcome = (|| {
            let source = manifest
                .sources
                .iter()
                .find(|s| s.id == reading.id)
                .ok_or_else(|| "File is no longer in the project.".to_owned())?;
            if source.kind == ProjectSourceKind::Pdf
                || source.path != reading.path
                || !source
                    .file_intake
                    .as_ref()
                    .is_some_and(|d| d.awaiting_extraction && !d.set_aside)
            {
                return Err("File selection changed.".into());
            }
            crate::sources::cache::verify_source(&reading.path, &reading.digest)?;
            mark_file_extracted(&mut manifest, &reading.id, None, reading.reasons)
        })();
        match outcome {
            Ok(()) => summary.extracted += 1,
            Err(error) => summary
                .failures
                .push(format!("{}: {error}", reading.path.display())),
        }
    }
    if summary.extracted > 0 {
        save_project_source_manifest(root, &manifest)?;
    }
    Ok(summary)
}

pub fn extraction_reason_codes_for_warnings(warnings: &[String]) -> Vec<String> {
    let mut codes = Vec::new();
    for warning in warnings {
        let warning = warning.to_lowercase();
        let code = if warning.contains("clamped") || warning.contains("render size") {
            "render_size_clamped"
        } else if warning.contains("ocr") {
            "ocr_generated"
        } else if warning.contains("low-quality") || warning.contains("low quality") {
            "low_text_density"
        } else if warning.contains("layout") {
            "layout_warning"
        } else if warning.contains("repeated") {
            "many_repeated_artifacts"
        } else {
            continue;
        };
        if !codes.contains(&code.to_string()) {
            codes.push(code.to_string());
        }
    }
    codes
}

/// Exclude a file without removing it or losing its previous extraction or
/// location-specific decisions. Restore the exact decision on reinstatement.
pub fn set_files_aside(
    root: &Path,
    ids: &[String],
    aside: bool,
    required: bool,
) -> Result<(), String> {
    let ids: HashSet<_> = ids.iter().collect();
    let _guard = exclusions_file_lock()?;
    let mut manifest = load_project_source_manifest(root)?;
    let old = load_exclusions(root, required)?;
    let mut exclusions = old.clone();
    for source in manifest
        .sources
        .iter_mut()
        .filter(|source| ids.contains(&source.id))
    {
        let state = source.file_intake.get_or_insert_with(Default::default);
        if state.set_aside == aside {
            continue;
        }
        if aside {
            state.suspended_exclusion = exclusions
                .entries
                .iter()
                .find(|e| e.source_id == source.id)
                .cloned();
            exclusions.entries.retain(|e| e.source_id != source.id);
        } else if let Some(entry) = state.suspended_exclusion.take() {
            exclusions.entries.push(entry);
        }
        state.set_aside = aside;
    }
    exclusions.canonicalise()?;
    if exclusions != old {
        save_exclusions(root, &exclusions)?;
    }
    if let Err(error) = save_project_source_manifest(root, &manifest) {
        if exclusions != old {
            save_exclusions(root, &old)?;
        }
        return Err(error);
    }
    Ok(())
}

#[cfg(all(test, feature = "native-extraction"))]
mod tests {
    use super::*;
    use crate::CancellationToken;
    use crate::preparation::inspection::PreparationLineRange;
    use crate::project::recognition::recognise_project_sources;
    use crate::text::speaker_labels::{SpeakerLabel, SpeakerLabelForm};
    use corpuswright_test_support::{RecognitionFixturePage as P, recognition_pdf_bytes};

    #[test]
    fn registration_acceptance_and_set_aside_survive_reopening() {
        if !crate::sources::pdf::ocr::pdfium_available() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let digital = root.join("digital.pdf");
        let scan = root.join("scan.pdf");
        std::fs::write(&digital, recognition_pdf_bytes(&[P::OneColumn]).unwrap()).unwrap();
        std::fs::write(&scan, recognition_pdf_bytes(&[P::Scan]).unwrap()).unwrap();
        let text = root.join("plain.txt");
        std::fs::write(&text, "Invented text.").unwrap();
        let registered = register_files(
            root,
            vec![
                digital.clone(),
                scan.clone(),
                text.clone(),
                digital.clone(),
                root.join("no.exe"),
            ],
        )
        .unwrap();
        assert_eq!(
            registered,
            FileRegistration {
                added_count: 3,
                duplicate_count: 1,
                ignored_count: 1
            }
        );
        let m = load_project_source_manifest(root).unwrap();
        assert_eq!(
            query_project_source_manifest(&m, &ProjectSourceQuery::default()).total_count,
            0
        );
        recognise_project_sources(
            root,
            &m.sources,
            &CancellationToken::new(),
            |_, _, _, _| {},
            |_| {},
        )
        .unwrap();
        assert_eq!(plan_file_extraction(root).unwrap().len(), 2);
        let id = stable_project_source_id(root, &scan);
        accept_file_batch(root, &[id], ProjectSourcePdfProfile::ForceOcr).unwrap();
        assert_eq!(plan_file_extraction(root).unwrap().len(), 3);
        let id = stable_project_source_id(root, &digital);
        complete_file_extraction(
            root,
            &id,
            Some(ProjectSourcePdfProfile::Standard),
            Vec::new(),
        )
        .unwrap();
        assert_eq!(
            query_project_source_manifest(
                &load_project_source_manifest(root).unwrap(),
                &ProjectSourceQuery::default()
            )
            .total_count,
            1
        );
        let exclusion = StoredPreparationExclusion {
            source_id: id.clone(),
            extraction_sha256: "a".repeat(64),
            ranges: vec![PreparationLineRange { start: 0, end: 1 }],
            labels: vec![SpeakerLabel {
                name: "Ana".into(),
                form: SpeakerLabelForm::Colon,
            }],
            not_applied: false,
        };
        let mut set = load_exclusions(root, false).unwrap();
        set.entries.push(exclusion.clone());
        save_exclusions(root, &set).unwrap();
        set_files_aside(root, std::slice::from_ref(&id), true, false).unwrap();
        let aside = load_project_source_manifest(root).unwrap();
        assert_eq!(aside.sources.len(), 3);
        assert_eq!(
            query_project_source_manifest(&aside, &ProjectSourceQuery::default()).total_count,
            0
        );
        assert!(load_exclusions(root, false).unwrap().entries.is_empty());
        set_files_aside(root, &[id], false, false).unwrap();
        let restored = load_project_source_manifest(root).unwrap();
        assert_eq!(
            query_project_source_manifest(&restored, &ProjectSourceQuery::default()).total_count,
            1
        );
        assert_eq!(
            load_exclusions(root, false).unwrap().entries,
            vec![exclusion]
        );
    }

    #[test]
    fn adding_to_an_accepted_batch_reopens_it() {
        if !crate::sources::pdf::ocr::pdfium_available() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let a = root.join("a.pdf");
        let b = root.join("b.pdf");
        for path in [&a, &b] {
            std::fs::write(path, recognition_pdf_bytes(&[P::Scan]).unwrap()).unwrap();
        }
        register_files(root, vec![a.clone()]).unwrap();
        let recognise = || {
            recognise_project_sources(
                root,
                &load_project_source_manifest(root).unwrap().sources,
                &CancellationToken::new(),
                |_, _, _, _| {},
                |_| {},
            )
            .unwrap()
        };
        recognise();
        let id = stable_project_source_id(root, &a);
        accept_file_batch(
            root,
            std::slice::from_ref(&id),
            ProjectSourcePdfProfile::ForceOcr,
        )
        .unwrap();
        assert_eq!(plan_file_extraction(root).unwrap().len(), 1);
        register_files(root, vec![b.clone()]).unwrap();
        recognise();
        assert!(plan_file_extraction(root).unwrap().is_empty());
        accept_file_batch(
            root,
            &[id, stable_project_source_id(root, &b)],
            ProjectSourcePdfProfile::ForceOcr,
        )
        .unwrap();
        assert_eq!(plan_file_extraction(root).unwrap().len(), 2);
    }
    #[test]
    fn moving_an_extracted_file_into_an_accepted_batch_reopens_without_removing_text() {
        if !crate::sources::pdf::ocr::pdfium_available() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let a = root.join("a.pdf");
        let b = root.join("b.pdf");
        std::fs::write(&a, recognition_pdf_bytes(&[P::Scan]).unwrap()).unwrap();
        std::fs::write(&b, recognition_pdf_bytes(&[P::OneColumn]).unwrap()).unwrap();
        register_files(root, vec![a.clone(), b.clone()]).unwrap();
        recognise_project_sources(
            root,
            &load_project_source_manifest(root).unwrap().sources,
            &CancellationToken::new(),
            |_, _, _, _| {},
            |_| {},
        )
        .unwrap();
        let a_id = stable_project_source_id(root, &a);
        let b_id = stable_project_source_id(root, &b);
        accept_file_batch(
            root,
            std::slice::from_ref(&a_id),
            ProjectSourcePdfProfile::ForceOcr,
        )
        .unwrap();
        complete_file_extraction(
            root,
            &b_id,
            Some(ProjectSourcePdfProfile::Standard),
            Vec::new(),
        )
        .unwrap();
        assert_eq!(plan_file_extraction(root).unwrap().len(), 1);
        move_file_batch(root, &b_id, Some(PdfKind::ScanNone)).unwrap();
        assert!(plan_file_extraction(root).unwrap().is_empty());
        let manifest = load_project_source_manifest(root).unwrap();
        assert_eq!(
            query_project_source_manifest(&manifest, &ProjectSourceQuery::default()).total_count,
            1
        );
        assert_eq!(
            manifest
                .sources
                .iter()
                .find(|source| source.id == b_id)
                .unwrap()
                .pdf_profile,
            Some(ProjectSourcePdfProfile::Standard)
        );
        accept_file_batch(root, &[a_id, b_id], ProjectSourcePdfProfile::ForceOcr).unwrap();
        assert_eq!(plan_file_extraction(root).unwrap().len(), 2);
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileBatchSource {
    pub source: ProjectSource,
    pub recognition: Option<crate::sources::pdf::recognition::FileRecognition>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileExtractionSummary {
    pub extracted: usize,
    pub failures: Vec<String>,
}

pub fn file_batch_sources(root: &Path) -> Result<Vec<FileBatchSource>, String> {
    load_project_source_manifest(root)?
        .sources
        .into_iter()
        .map(|source| {
            let recognition = if source.kind == ProjectSourceKind::Pdf {
                load_source_recognition(root, &source.id)?
            } else {
                None
            };
            Ok(FileBatchSource {
                source,
                recognition,
            })
        })
        .collect()
}
