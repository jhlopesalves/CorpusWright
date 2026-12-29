use corpuswright_core::corpus::{
    DocumentRecord, scan_directory, word_count::count_words_for_record,
};
use corpuswright_core::preparation::inspection::{
    PreparationBlockKind, PreparationExclusions, PreparationLineRange, PreparationRule,
    cleaning_rule_effect, preparation_blocks, preparation_text_summaries,
};
use corpuswright_core::preparation::repeated_artifacts::{
    RepeatedArtifactScanError, RepeatedArtifactScanPhase,
};
use corpuswright_core::preparation::repeated_passages::{
    PassageKind, PassagePosition, PassageReason, PassageScanConfig, RepeatedPassageReport,
    scan_repeated_passages,
};
use corpuswright_core::{CancellationToken, CleaningConfig};

/// Generate three small source texts with a recurring notice, a variable field,
/// unmatched short lines, distinct long prose, headings and separators.
fn fixture_records() -> (tempfile::TempDir, Vec<DocumentRecord>) {
    let directory = tempfile::tempdir().unwrap();
    for (name, topic, title) in [
        ("a", "botany", "Botany"),
        ("b", "history", "History"),
        ("c", "astronomy", "Astronomy"),
    ] {
        let text = format!(
            "Copyright of the example collection\n\nTitle: {title}\nEdition {name}\nAll rights reserved.\n\n\
             The narrative in this text concerns {topic} and discusses its particular subject in an extended and original paragraph unlike the other texts.\n\
             CHAPTER II\n\
             The next section examines a different problem in {topic} and explains it in another extended paragraph composed especially for this test.\n\
             ***\nThis ends the account of {topic}.\n"
        );
        std::fs::write(directory.path().join(format!("{name}.txt")), text).unwrap();
    }
    let records = scan_directory(directory.path()).unwrap().files;
    (directory, records)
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
    let (_directory, mut records) = fixture_records();
    let report = find(&records);
    assert_eq!(report.passages.len(), 1);
    let passage = &report.passages[0];
    assert_eq!(passage.kind, PassageKind::Notice);
    assert_eq!(passage.reason, PassageReason::LegalVocabulary);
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
    assert!(
        report
            .lines
            .iter()
            .any(|line| line.kind == PassageKind::Heading)
    );
    assert!(
        report
            .lines
            .iter()
            .any(|line| line.kind == PassageKind::Separator)
    );
    records.reverse();
    assert_eq!(report, find(&records));
}

#[test]
fn empty_single_unique_and_identical_texts() {
    assert!(find(&[]).passages.is_empty());
    let (_directory, records) = fixture_records();
    assert!(find(&records[..1]).passages.is_empty());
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
    let (_directory, records) = fixture_records();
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

#[test]
fn rule_effects_blocks_and_token_counts_use_the_cleaner() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("a.txt"),
        "KEEP This!\nRemove this\n123,456 and a-b\nhttps://example.com\n",
    )
    .unwrap();
    std::fs::write(
        dir.path().join("b.txt"),
        "Keep that.\nhttps://example.com\n",
    )
    .unwrap();
    let records = scan_directory(dir.path()).unwrap().files;
    let config = CleaningConfig {
        lowercase: true,
        remove_url_only_lines: true,
        ..Default::default()
    };
    let effect = cleaning_rule_effect(
        &records,
        &config,
        PreparationRule::RemoveUrlOnlyLines,
        &[],
        None,
    )
    .unwrap();
    assert_eq!((effect.removed, effect.changed, effect.texts), (2, 0, 2));
    let summary = preparation_text_summaries(&records, &config, &[], None).unwrap();
    for record in &records {
        let item = summary
            .iter()
            .find(|item| item.source_path == record.source_path)
            .unwrap();
        assert_eq!(
            item.before,
            count_words_for_record(record, &CleaningConfig::default(), None)
                .unwrap()
                .count
        );
        assert_eq!(
            item.after,
            count_words_for_record(record, &config, None).unwrap().count
        );
    }
    let ranges = vec![PreparationLineRange { start: 1, end: 1 }];
    let blocks = preparation_blocks(&records[0], &config, &ranges, None).unwrap();
    assert_eq!(blocks.len(), 4);
    assert_eq!(blocks[0].kind, PreparationBlockKind::Changed);
    assert_eq!(blocks[0].was, ["KEEP This!"]);
    assert_eq!(blocks[0].lines, ["keep this!"]);
    assert_eq!(blocks[1].kind, PreparationBlockKind::Cut);
    assert_eq!(blocks[2].kind, PreparationBlockKind::Kept);
    assert_eq!(blocks[3].kind, PreparationBlockKind::Cut);
    let excluded = preparation_text_summaries(
        &records,
        &config,
        &[PreparationExclusions {
            source_path: records[0].source_path.clone(),
            ranges: ranges.clone(),
        }],
        None,
    )
    .unwrap();
    assert_eq!(excluded[0].spans, ranges);
    assert_eq!(excluded[0].after + 2, summary[0].after);
    assert_eq!(excluded[1], summary[1]);
    assert!(
        preparation_blocks(
            &records[0],
            &config,
            &[PreparationLineRange {
                start: 100,
                end: 101
            }],
            None
        )
        .is_err()
    );
}

#[test]
fn pdf_page_edges_are_evidence_for_running_lines_and_page_numbers() {
    use corpuswright_core::sources::cache::{CacheEntry, ExtractionCache, source_digest};
    use corpuswright_core::sources::pdf::PdfExtractionOptions;
    let dir = tempfile::tempdir().unwrap();
    for index in 0..3 {
        // Materialised extracted pages are the normal route for OCR PDFs.
        std::fs::write(dir.path().join(format!("{index}.pdf")), "test").unwrap();
    }
    let records = scan_directory(dir.path()).unwrap().files;
    let cache = ExtractionCache::new();
    let cleaning = CleaningConfig::default();
    for (index, record) in records.iter().enumerate() {
        let pages = vec![String::new(), format!("Journal of tests\n{}", (0..8).map(|line| format!("This is original text in document {index} at line {line}, with enough material to ensure the opening matcher does not see it as repeated.")).collect::<Vec<_>>().join("\n")), format!("{}\n{}", (0..7).map(|line| format!("Another body in document {index} at line {line} has its own substantial original text and must never count as matched in this test.")).collect::<Vec<_>>().join("\n"), 10 + index)];
        cache
            .insert_extracted_for_source(
                record,
                Some(PdfExtractionOptions::raw_from_cleaning_config(&cleaning)),
                &cleaning,
                &source_digest(&record.source_path).unwrap(),
                CacheEntry {
                    extracted_text: pages[1..].join("\n\n"),
                    warnings: Vec::new(),
                    page_count: Some(3),
                    page_texts: Some(pages),
                },
            )
            .unwrap();
    }
    let report = scan_repeated_passages(
        &records,
        &PassageScanConfig::default(),
        &cleaning,
        Some(&cache),
        &CancellationToken::new(),
        |_| {},
    )
    .unwrap();
    assert!(
        report
            .lines
            .iter()
            .any(|line| line.kind == PassageKind::RunningHeaderFooter
                && line.reason == PassageReason::PageEdgeRecurrence)
    );
    assert!(
        report
            .lines
            .iter()
            .any(|line| line.kind == PassageKind::PageNumber
                && line.reason == PassageReason::NumeralsAtPageEdges)
    );
}

#[test]
fn prepare_and_analysis_count_the_same_lexical_population() {
    use corpuswright_core::analysis::{
        AnalysisBuildOptions, CorpusOverviewContext, build_analysis_corpus,
        cleaning_config_signature, resolve_analysis_input,
    };
    use corpuswright_core::sources::cache::{DocumentTextMode, document_text_for_record};
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("a.txt"),
        "A 123,456. café can’t — a-b; punctuation!\nhttps://example.org\n",
    )
    .unwrap();
    let records = scan_directory(dir.path()).unwrap().files;
    let cleaning = CleaningConfig {
        lowercase: true,
        remove_url_only_lines: true,
        ..Default::default()
    };
    let summaries = preparation_text_summaries(&records, &cleaning, &[], None).unwrap();
    let corpus = build_analysis_corpus(
        &records,
        AnalysisBuildOptions {
            built_at: "2026-01-01T00:00:00Z".into(),
            build_signature: "test".into(),
            processing_config_signature: cleaning_config_signature(&cleaning),
            overview_context: CorpusOverviewContext::default(),
            udpipe_model_dir: None,
            force_compute_hashes: false,
            language_overrides: [(0, "en".into())].into_iter().collect(),
            tokenization: Default::default(),
            annotation_cache_root: None,
        },
        &CancellationToken::new(),
        |record| {
            Ok(resolve_analysis_input(
                record,
                &cleaning,
                |record, config| {
                    document_text_for_record(record, config, DocumentTextMode::Processed, None)
                        .map(|text| text.text)
                },
                |record, config| {
                    document_text_for_record(record, config, DocumentTextMode::Original, None)
                        .map(|text| text.text)
                },
            ))
        },
        |_| {},
    )
    .unwrap();
    assert_eq!(summaries[0].after as u64, corpus.overview().total_tokens);
}

#[test]
fn docx_exclusions_preserve_extraction_options() {
    use corpuswright_core::sources::cache::{DocumentTextMode, document_text_for_record};
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(
        dir.path().join("a.docx"),
        corpuswright_test_support::comprehensive_docx_bytes().unwrap(),
    )
    .unwrap();
    let records = scan_directory(dir.path()).unwrap().files;
    let cleaning = CleaningConfig {
        remove_headers: true,
        ..Default::default()
    };
    let plain = preparation_text_summaries(&records, &cleaning, &[], None).unwrap();
    assert_eq!(
        plain[0].after,
        count_words_for_record(&records[0], &cleaning, None)
            .unwrap()
            .count
    );
    let raw =
        document_text_for_record(&records[0], &cleaning, DocumentTextMode::Original, None).unwrap();
    let at = raw
        .text
        .lines()
        .position(|line| line.contains("Synthetic footer"))
        .unwrap();
    let excluded = preparation_text_summaries(
        &records,
        &cleaning,
        &[PreparationExclusions {
            source_path: records[0].source_path.clone(),
            ranges: vec![PreparationLineRange { start: at, end: at }],
        }],
        None,
    )
    .unwrap();
    assert_eq!(excluded[0].after + 2, plain[0].after);
}

#[test]
fn single_rule_effect_uses_its_own_configuration() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.txt"), "UPPERCASE\nhttps://example.com\n").unwrap();
    let records = scan_directory(dir.path()).unwrap().files;
    let active = CleaningConfig {
        lowercase: true,
        ..Default::default()
    };
    let effect = cleaning_rule_effect(
        &records,
        &active,
        PreparationRule::RemoveUrlOnlyLines,
        &[],
        None,
    )
    .unwrap();
    assert_eq!((effect.removed, effect.changed, effect.texts), (1, 0, 1));
}
