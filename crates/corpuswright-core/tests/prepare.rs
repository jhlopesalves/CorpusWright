use corpuswright_core::corpus::{DocumentRecord, scan_directory};
use corpuswright_core::preparation::repeated_artifacts::{
    RepeatedArtifactScanError, RepeatedArtifactScanPhase,
};
use corpuswright_core::preparation::repeated_passages::{
    PassagePosition, PassageScanConfig, RepeatedPassageReport, scan_repeated_passages,
};
use corpuswright_core::{CancellationToken, CleaningConfig};
use std::path::Path;

fn records() -> Vec<DocumentRecord> {
    scan_directory(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/prepare"))
        .unwrap()
        .files
}

fn find(records: &[DocumentRecord]) -> RepeatedPassageReport {
    scan_repeated_passages(
        records,
        &PassageScanConfig::default(),
        &CleaningConfig::default(),
        None,
        &CancellationToken::new(),
        |_| {},
    )
    .unwrap()
}

#[test]
fn finds_passages_with_variable_fields_and_preserves_remaining_lines() {
    let mut records = records();
    let report = find(&records);
    assert_eq!(report.passages.len(), 1);
    let passage = &report.passages[0];
    assert_eq!(passage.place, PassagePosition::Start);
    assert_eq!(passage.varying, 2);
    assert_eq!(passage.texts, 3);
    assert!(
        passage
            .places
            .iter()
            .all(|place| place.start == 0 && place.end == 4)
    );
    assert_eq!(report.lines.len(), 2);
    records.reverse();
    assert_eq!(report, find(&records));
}

#[test]
fn empty_single_unique_and_identical_texts() {
    assert!(find(&[]).passages.is_empty());
    assert!(find(&records()[..1]).passages.is_empty());
    let dir = tempfile::tempdir().unwrap();
    for (name, text) in [
        ("a.txt", "One unique line\nAnother distinct line"),
        ("b.txt", "Different words here\nAnother text entirely"),
        ("c.txt", "A third document\nUnrelated prose follows"),
    ] {
        std::fs::write(dir.path().join(name), text).unwrap();
    }
    let unique = scan_directory(dir.path()).unwrap().files;
    assert!(find(&unique).passages.is_empty());
    for record in &unique {
        std::fs::write(
            &record.source_path,
            "These are shared words\nAnother shared line\n",
        )
        .unwrap();
    }
    let identical = find(&scan_directory(dir.path()).unwrap().files);
    assert_eq!(identical.passages.len(), 1);
    assert_eq!(identical.passages[0].texts, 3);
    assert!(identical.lines.is_empty());
}

#[test]
fn scan_reports_progress_and_observes_cancellation_and_ceiling() {
    let records = records();
    let config = CleaningConfig::default();
    let mut phases = Vec::new();
    let result = scan_repeated_passages(
        &records,
        &PassageScanConfig::default(),
        &config,
        None,
        &CancellationToken::new(),
        |progress| phases.push(progress.phase),
    );
    assert!(result.is_ok());
    phases.dedup();
    assert_eq!(
        phases,
        vec![
            RepeatedArtifactScanPhase::Pass1Scanning,
            RepeatedArtifactScanPhase::Filtering,
            RepeatedArtifactScanPhase::Pass2Materialising
        ]
    );
    let cancel = CancellationToken::new();
    let result = scan_repeated_passages(
        &records,
        &PassageScanConfig::default(),
        &config,
        None,
        &cancel,
        |event| {
            if event.files_completed == 1 {
                cancel.cancel();
            }
        },
    );
    assert_eq!(result.unwrap_err(), RepeatedArtifactScanError::Cancelled);
    let result = scan_repeated_passages(
        &records,
        &PassageScanConfig {
            memory_ceiling_bytes: 1024,
            ..Default::default()
        },
        &config,
        None,
        &CancellationToken::new(),
        |_| {},
    );
    assert!(matches!(
        result,
        Err(RepeatedArtifactScanError::CorpusTooLarge { .. })
    ));
}
