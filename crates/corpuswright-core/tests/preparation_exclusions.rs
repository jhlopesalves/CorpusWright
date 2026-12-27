use corpuswright_core::corpus::preview::{PreviewOptions, preview_processed_files};
use corpuswright_core::corpus::{
    DocumentRecord, DocumentType, scan_directory, word_count::count_words_for_record,
};
use corpuswright_core::export::{ExportOptions, export_corpus};
use corpuswright_core::preparation::exclusions::project_context::ProjectPreparation;
use corpuswright_core::preparation::exclusions::{
    PreparationExclusionSet, atomic_write, exclusions_path, load_exclusions, resolve_exclusions,
    save_exclusions,
};
use corpuswright_core::preparation::inspection::{
    PreparationBlockKind, PreparationLineRange, preparation_blocks, preparation_text_summaries,
};
use corpuswright_core::project::sources::stable_project_source_id;
use corpuswright_core::sources::cache::{
    CacheEntry, DocumentTextMode, ExtractionCache, document_text_for_record, source_digest,
};
use corpuswright_core::sources::pdf::PdfExtractionOptions;
use corpuswright_core::text::tokenisation::{TokenizationConfig, tokenize};
use corpuswright_core::{CancellationToken, CleaningConfig};
use std::collections::BTreeSet;
use std::path::Path;

fn ids(root: &Path, records: &[DocumentRecord]) -> BTreeSet<String> {
    records
        .iter()
        .map(|record| stable_project_source_id(root, &record.source_path))
        .collect()
}
fn original(
    record: &DocumentRecord,
    config: &CleaningConfig,
    cache: &ExtractionCache,
) -> Result<String, String> {
    document_text_for_record(record, config, DocumentTextMode::Original, Some(cache))
        .map(|text| text.text)
}
fn range(start: usize, end: usize) -> PreparationLineRange {
    PreparationLineRange { start, end }
}
fn words(text: &str) -> usize {
    tokenize(text, 0, &TokenizationConfig::default())
        .iter()
        .filter(|token| token.counts_as_word())
        .count()
}

#[test]
fn all_processing_routes_share_exclusions_in_each_document_format() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("sources");
    std::fs::create_dir(&root).unwrap();
    let out = dir.path().join("export");
    std::fs::write(root.join("a.txt"), "COMMON NOTICE\nText body survives.\n").unwrap();
    std::fs::write(root.join("b.txt"), "COMMON NOTICE\nOther body survives.\n").unwrap();
    std::fs::write(
        root.join("a.html"),
        "<html><body>\n<p>HTML NOTICE</p>\n<p>HTML body survives.</p>\n</body></html>\n",
    )
    .unwrap();
    std::fs::write(
        root.join("a.docx"),
        corpuswright_test_support::comprehensive_docx_bytes().unwrap(),
    )
    .unwrap();
    std::fs::write(
        root.join("a.pdf"),
        corpuswright_test_support::born_digital_pdf_bytes(&["PDF NOTICE", "PDF body survives."])
            .unwrap(),
    )
    .unwrap();
    let records = scan_directory(&root).unwrap().files;
    let cache = ExtractionCache::new();
    let mut config = CleaningConfig {
        extract_html: true,
        lowercase: true,
        removal_rules: vec![corpuswright_core::preparation::cleaning::RemovalRule {
            id: "pdf-top".into(),
            label: "PDF page top".into(),
            source: corpuswright_core::preparation::cleaning::RemovalRuleSource::Manual,
            matcher: corpuswright_core::preparation::cleaning::RemovalMatcher::Literal {
                text: "PDF TOP".into(),
            },
            scope: corpuswright_core::preparation::cleaning::RemovalScope::PageTop,
            enabled: true,
        }],
        ..Default::default()
    };
    let pdf = records
        .iter()
        .find(|record| record.document_type == DocumentType::Pdf)
        .unwrap();
    cache
        .insert_extracted_for_source(
            pdf,
            Some(PdfExtractionOptions::raw_from_record_and_cleaning_config(
                pdf, &config,
            )),
            &config,
            &source_digest(&pdf.source_path).unwrap(),
            CacheEntry {
                extracted_text: "PDF NOTICE\nPDF TOP\nPDF body survives.".into(),
                warnings: vec![],
                page_count: Some(1),
                page_texts: Some(vec!["PDF NOTICE\nPDF TOP\nPDF body survives.".into()]),
            },
        )
        .unwrap();
    let mut set = PreparationExclusionSet::default();
    for record in &records {
        let name = record.source_path.file_name().unwrap().to_str().unwrap();
        let needle = match name {
            "a.txt" => "COMMON NOTICE",
            "a.html" => "HTML NOTICE",
            "a.docx" => "Synthetic header",
            "a.pdf" => "PDF NOTICE",
            _ => continue,
        };
        let text = original(record, &config, &cache).unwrap();
        let at = text.lines().position(|line| line.contains(needle)).unwrap();
        set.replace(
            stable_project_source_id(&root, &record.source_path),
            &text,
            vec![range(at, at)],
        )
        .unwrap();
    }
    config.prepare_exclusions_digest = set.digest();
    save_exclusions(&root, &set).unwrap();
    cache.bind_preparation_project(
        ProjectPreparation::new(
            root.clone(),
            true,
            records.clone(),
            ids(&root, &records),
            None,
        )
        .unwrap(),
    );
    let scoped = cache.for_preparation(&config).unwrap();
    let preview = preview_processed_files(
        &records,
        &PreviewOptions {
            max_chars_per_file: None,
            include_paths: true,
            max_files: None,
        },
        &config,
        Some(&scoped),
    )
    .unwrap();
    let summaries = preparation_text_summaries(&records, &config, &[], Some(&scoped)).unwrap();
    let export = export_corpus(
        &records,
        &out,
        &config,
        &ExportOptions::default(),
        None,
        Some(&scoped),
    )
    .unwrap();
    let audit = export.manifest.preparation_exclusions.as_ref().unwrap();
    assert_eq!((audit.texts, audit.ranges), (4, 4));
    assert_eq!(Some(audit.digest.clone()), config.prepare_exclusions_digest);
    for record in &records {
        let name = record.source_path.file_name().unwrap().to_str().unwrap();
        let text =
            document_text_for_record(record, &config, DocumentTextMode::Processed, Some(&scoped))
                .unwrap()
                .text;
        let summary = summaries
            .iter()
            .find(|item| item.source_path == record.source_path)
            .unwrap();
        let file = preview
            .files
            .iter()
            .find(|item| item.source_path == record.source_path)
            .unwrap();
        let exported = export
            .manifest
            .files
            .iter()
            .find(|item| item.source_path == record.source_path)
            .unwrap();
        assert_eq!(file.text, text);
        assert_eq!(
            std::fs::read_to_string(out.join(&exported.output_path)).unwrap(),
            text
        );
        assert_eq!(
            count_words_for_record(record, &config, Some(&scoped))
                .unwrap()
                .count,
            words(&text)
        );
        assert_eq!(summary.after, words(&text));
        if name == "b.txt" {
            assert!(text.contains("common notice"));
            assert!(summary.spans.is_empty());
        } else {
            let blocks = preparation_blocks(record, &config, &[], Some(&scoped)).unwrap();
            assert!(
                blocks
                    .iter()
                    .any(|block| block.kind == PreparationBlockKind::Cut)
            );
            assert_eq!(summary.spans.len(), 1);
            let needle = match name {
                "a.txt" => "common notice",
                "a.html" => "html notice",
                "a.docx" => "synthetic header",
                "a.pdf" => "pdf notice",
                _ => unreachable!(),
            };
            assert!(!text.contains(needle), "{name}: {text}");
            if name == "a.pdf" {
                assert!(!text.contains("pdf top"));
            }
        }
    }
    // Analysis uses the same processed text, not a fallback that would restore exclusions.
    use corpuswright_core::analysis::{
        AnalysisBuildOptions, CorpusOverviewContext, build_analysis_corpus,
        cleaning_config_signature, resolve_analysis_input,
    };
    let corpus = build_analysis_corpus(
        &records,
        AnalysisBuildOptions {
            built_at: "2026-01-01T00:00:00Z".into(),
            build_signature: "test".into(),
            processing_config_signature: cleaning_config_signature(&config),
            overview_context: CorpusOverviewContext::default(),
            udpipe_model_dir: None,
            force_compute_hashes: false,
            language_overrides: (0..records.len()).map(|id| (id, "en".into())).collect(),
            tokenization: Default::default(),
            annotation_cache_root: None,
        },
        &CancellationToken::new(),
        |record| {
            Ok(resolve_analysis_input(
                record,
                &config,
                |record, config| {
                    document_text_for_record(
                        record,
                        config,
                        DocumentTextMode::Processed,
                        Some(&scoped),
                    )
                    .map(|text| text.text)
                },
                |record, config| original(record, config, &scoped),
            ))
        },
        |_| {},
    )
    .unwrap();
    assert_eq!(
        corpus.overview().total_tokens,
        summaries.iter().map(|item| item.after as u64).sum::<u64>()
    );
}

#[test]
fn source_removal_rename_duplicate_and_changed_extractions() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let a = root.join("a.txt");
    let b = root.join("b.txt");
    let moved = root.join("moved.txt");
    std::fs::write(&a, "notice\nbody").unwrap();
    let mut set = PreparationExclusionSet::default();
    set.replace(
        stable_project_source_id(root, &a),
        "notice\nbody",
        vec![range(0, 0)],
    )
    .unwrap();
    let digest = set.digest();
    let resolve = |set: &PreparationExclusionSet| {
        let records = scan_directory(root).unwrap().files;
        resolve_exclusions(root, &records, &ids(root, &records), set, |record| {
            std::fs::read_to_string(&record.source_path).map_err(|error| error.to_string())
        })
        .unwrap()
    };
    assert_eq!(resolve(&set).report.texts_not_applied, 0);
    std::fs::write(&b, "different\nbody").unwrap();
    assert_eq!(resolve(&set).report.applied.len(), 1);
    std::fs::rename(&a, &moved).unwrap();
    assert_eq!(resolve(&set).report.applied[0].source_path, moved);
    std::fs::write(&b, "notice\nbody").unwrap();
    assert_eq!(resolve(&set).report.texts_not_applied, 1);
    std::fs::remove_file(&b).unwrap();
    assert_eq!(resolve(&set).report.applied[0].source_path, moved);
    std::fs::rename(&moved, &a).unwrap();
    std::fs::write(&a, "different extraction\nbody").unwrap();
    let pending = resolve(&set).report;
    assert_eq!(pending.texts_not_applied, 1);
    assert_eq!(pending.digest, digest);
    assert!(pending.set.entries[0].not_applied);
    std::fs::write(&a, "notice\nbody").unwrap();
    assert_eq!(resolve(&pending.set).report.texts_not_applied, 0);
    std::fs::remove_file(&a).unwrap();
    assert_eq!(resolve(&set).report.texts_not_applied, 1);
}

#[test]
fn canonical_digest_and_damaged_or_newer_files_fail_closed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.txt");
    let id = stable_project_source_id(dir.path(), &path);
    let mut a = PreparationExclusionSet::default();
    let mut b = a.clone();
    a.replace(
        id.clone(),
        "a\nb\nc\nd",
        vec![range(2, 2), range(0, 1), range(1, 2)],
    )
    .unwrap();
    b.replace(id, "a\nb\nc\nd", vec![range(0, 2)]).unwrap();
    assert_eq!(a.digest(), b.digest());
    assert_eq!(a.entries[0].ranges, vec![range(0, 2)]);
    save_exclusions(dir.path(), &a).unwrap();
    assert_eq!(load_exclusions(dir.path(), true).unwrap(), a);
    let old = std::fs::read(exclusions_path(dir.path())).unwrap();
    let mut damaged = a.clone();
    damaged.entries[0].ranges = vec![range(3, 1)];
    assert!(save_exclusions(dir.path(), &damaged).is_err());
    assert_eq!(std::fs::read(exclusions_path(dir.path())).unwrap(), old);
    atomic_write(&exclusions_path(dir.path()), b"{damaged").unwrap();
    assert!(load_exclusions(dir.path(), true).is_err());
    atomic_write(
        &exclusions_path(dir.path()),
        b"{\"version\":3,\"entries\":[]}",
    )
    .unwrap();
    assert!(
        load_exclusions(dir.path(), true)
            .unwrap_err()
            .contains("Unsupported")
    );
    assert!(PreparationExclusionSet::default().digest().is_none());
    let empty_config = serde_json::to_value(CleaningConfig::default()).unwrap();
    assert!(empty_config.get("prepare_exclusions_digest").is_none());
    assert_eq!(
        serde_json::from_value::<CleaningConfig>(empty_config).unwrap(),
        CleaningConfig::default()
    );
}

#[test]
fn repeated_discovery_is_independent_but_processed_artefacts_and_rule_effects_apply_ranges() {
    use corpuswright_core::preparation::inspection::{PreparationRule, cleaning_rule_effect};
    use corpuswright_core::preparation::repeated_artifacts::{
        RepeatedArtifactScanConfig, no_cancellation,
        scan_repeated_artifacts_report_with_cancel_and_cache,
    };
    use corpuswright_core::preparation::repeated_passages::{
        PassageScanConfig, scan_repeated_passages,
    };
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for (name, subject) in [("a", "botany"), ("b", "history"), ("c", "astronomy")] {
        std::fs::write(root.join(format!("{name}.txt")),format!("Copyright of the example collection\nAll rights reserved.\nhttps://example.com\nThis narrative concerns {subject} and provides a long original body line with substantially different content from the texts in the small collection.\n")).unwrap();
    }
    let records = scan_directory(root).unwrap().files;
    let cache = ExtractionCache::new();
    let before = scan_repeated_passages(
        &records,
        &PassageScanConfig::default(),
        &CleaningConfig::default(),
        Some(&cache),
        &CancellationToken::new(),
        |_| {},
    )
    .unwrap();
    let mut set = PreparationExclusionSet::default();
    set.replace(
        stable_project_source_id(root, &records[0].source_path),
        &original(&records[0], &CleaningConfig::default(), &cache).unwrap(),
        vec![range(0, 2)],
    )
    .unwrap();
    save_exclusions(root, &set).unwrap();
    let config = CleaningConfig {
        prepare_exclusions_digest: set.digest(),
        ..Default::default()
    };
    cache.bind_preparation_project(
        ProjectPreparation::new(
            root.to_path_buf(),
            true,
            records.clone(),
            ids(root, &records),
            None,
        )
        .unwrap(),
    );
    let after = scan_repeated_passages(
        &records,
        &PassageScanConfig::default(),
        &config,
        Some(&cache),
        &CancellationToken::new(),
        |_| {},
    )
    .unwrap();
    assert_eq!(before, after); // excluded passages remain discoverable in original coordinates.
    let legacy = RepeatedArtifactScanConfig {
        analyse_processed_text: true,
        min_files: 3,
        min_occurrences: 3,
        ..Default::default()
    };
    let processed = scan_repeated_artifacts_report_with_cancel_and_cache(
        &records,
        &legacy,
        &config,
        Some(&cache),
        &no_cancellation(),
    )
    .unwrap();
    assert!(
        processed
            .candidates
            .iter()
            .all(|candidate| !candidate.display_text.contains("All rights reserved."))
    );
    let effects = cleaning_rule_effect(
        &records,
        &config,
        PreparationRule::RemoveUrlOnlyLines,
        &[],
        Some(&cache),
    )
    .unwrap();
    assert_eq!((effects.removed, effects.texts), (2, 2));
    // A damaged sidecar never results in a new processed preview or token count.
    atomic_write(&exclusions_path(root), b"{bad").unwrap();
    assert!(
        preview_processed_files(&records, &PreviewOptions::default(), &config, Some(&cache))
            .is_err()
    );
    assert!(count_words_for_record(&records[0], &config, Some(&cache)).is_err());
}

#[test]
fn changed_pdf_extraction_becomes_pending_and_applies_again_when_restored() {
    use corpuswright_core::preparation::cleaning::PdfTextSource;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::write(root.join("source.pdf"), b"%PDF-1.4").unwrap();
    let records = scan_directory(root).unwrap().files;
    let record = &records[0];
    let cache = ExtractionCache::new();
    let normal = CleaningConfig::default();
    let alternate = CleaningConfig {
        pdf_text_source: PdfTextSource::ForceOcr,
        ..normal.clone()
    };
    for (config, text) in [
        (&normal, "notice\nbody"),
        (&alternate, "different extraction\nbody"),
    ] {
        cache
            .insert_extracted_for_source(
                record,
                Some(PdfExtractionOptions::raw_from_record_and_cleaning_config(
                    record, config,
                )),
                config,
                &source_digest(&record.source_path).unwrap(),
                CacheEntry {
                    extracted_text: text.into(),
                    warnings: vec![],
                    page_count: Some(1),
                    page_texts: Some(vec![text.into()]),
                },
            )
            .unwrap();
    }
    let mut set = PreparationExclusionSet::default();
    set.replace(
        stable_project_source_id(root, &record.source_path),
        "notice\nbody",
        vec![range(0, 0)],
    )
    .unwrap();
    save_exclusions(root, &set).unwrap();
    cache.bind_preparation_project(
        ProjectPreparation::new(
            root.to_path_buf(),
            true,
            records.clone(),
            ids(root, &records),
            None,
        )
        .unwrap(),
    );
    let normal = CleaningConfig {
        prepare_exclusions_digest: set.digest(),
        ..normal
    };
    let alternate = CleaningConfig {
        prepare_exclusions_digest: set.digest(),
        ..alternate
    };
    assert_eq!(
        document_text_for_record(record, &normal, DocumentTextMode::Processed, Some(&cache))
            .unwrap()
            .text,
        "body"
    );
    assert_eq!(
        document_text_for_record(
            record,
            &alternate,
            DocumentTextMode::Processed,
            Some(&cache)
        )
        .unwrap()
        .text,
        "different extraction\nbody"
    );
    assert!(load_exclusions(root, true).unwrap().entries[0].not_applied);
    assert_eq!(
        cache
            .preparation_report(&alternate)
            .unwrap()
            .texts_not_applied,
        1
    );
    assert_eq!(
        document_text_for_record(record, &normal, DocumentTextMode::Processed, Some(&cache))
            .unwrap()
            .text,
        "body"
    );
    assert!(!load_exclusions(root, true).unwrap().entries[0].not_applied);
    assert_eq!(
        cache.preparation_report(&normal).unwrap().texts_not_applied,
        0
    );
}

/// A project whose decisions are saved and bound to its cache, as the application does.
fn bind(root: &Path, records: &[DocumentRecord], cache: &ExtractionCache) {
    cache.bind_preparation_project(
        ProjectPreparation::new(
            root.to_path_buf(),
            true,
            records.to_vec(),
            ids(root, records),
            None,
        )
        .unwrap(),
    );
}

#[test]
fn speaker_labels_stay_in_the_texts_and_leave_every_count() {
    use corpuswright_core::text::speaker_labels::{SpeakerLabel, SpeakerLabelForm};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("sources");
    std::fs::create_dir(&root).unwrap();
    let interview = "Interview\nPaul: Yes, Paul was there.\nMildred: He was.\nPaul: Good.\n";
    std::fs::write(root.join("a.txt"), interview).unwrap();
    std::fs::write(root.join("b.txt"), "Paul: This text has no decision.\n").unwrap();
    let records = scan_directory(&root).unwrap().files;
    let record = &records[0];
    let source = stable_project_source_id(&root, &record.source_path);
    let names = ["Paul", "Mildred"].map(|name| SpeakerLabel {
        form: SpeakerLabelForm::Colon,
        name: name.to_string(),
    });

    let mut set = PreparationExclusionSet::default();
    set.replace(source.clone(), interview, vec![range(0, 0)])
        .unwrap();
    let lines_only = set.clone();
    assert_eq!(lines_only.version, 1);
    set.replace_labels(source.clone(), interview, names.to_vec())
        .unwrap();
    assert_eq!(set.version, 2, "earlier versions refuse a set with labels");
    assert_eq!(set.entries[0].ranges, [range(0, 0)]);
    assert_ne!(set.digest(), lines_only.digest());

    let mut config = CleaningConfig {
        lowercase: true,
        join_line_breaks: true,
        ..Default::default()
    };
    config.prepare_exclusions_digest = set.digest();
    save_exclusions(&root, &set).unwrap();
    assert_eq!(load_exclusions(&root, true).unwrap(), set);
    let cache = ExtractionCache::new();
    bind(&root, &records, &cache);

    let count = |record| {
        count_words_for_record(record, &config, Some(&cache))
            .unwrap()
            .count
    };
    // yes paul was there he was good
    assert_eq!(count(record), 7);
    assert_eq!(count(&records[1]), 6);
    let report = cache.preparation_report(&config).unwrap();
    assert_eq!(report.speaker_labels.len(), 1);
    assert_eq!(report.applied.len(), 1);

    let out = dir.path().join("export");
    let export = export_corpus(
        &records,
        &out,
        &config,
        &ExportOptions::default(),
        None,
        Some(&cache),
    )
    .unwrap();
    let written = std::fs::read_to_string(&export.manifest.files[0].output_path)
        .or_else(|_| std::fs::read_to_string(out.join("texts/a.txt")))
        .unwrap();
    assert_eq!(
        written.trim(),
        "paul: yes, paul was there. mildred: he was. paul: good."
    );
    let record_of_labels = export.manifest.speaker_labels_not_counted.unwrap();
    assert_eq!((record_of_labels.labels, record_of_labels.texts), (3, 1));

    // Without labels the set and its identity are those of the lines alone.
    set.replace_labels(source, interview, Vec::new()).unwrap();
    assert_eq!(set.digest(), lines_only.digest());
    set.clear_ranges().unwrap();
    assert_eq!(set.digest(), None);
}
