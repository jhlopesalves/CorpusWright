//! Long work done in steps has the answer of the same work done at once, and leaves nothing when it
//! is dropped in the middle.

use corpuswright_core::analysis::commands::AnalysisBuildEnvironment;
use corpuswright_core::analysis::{
    AnalysisInputResolution, CorpusOverviewContext, build_analysis_corpus,
    build_analysis_corpus_in_steps, resolve_analysis_input,
};
use corpuswright_core::corpus::{DocumentRecord, scan_directory};
use corpuswright_core::export::{ExportOptions, export_corpus, export_corpus_in_steps};
use corpuswright_core::preparation::repeated_passages::{
    PassageScanConfig, scan_repeated_passages, scan_repeated_passages_in_steps,
};
use corpuswright_core::project::manifest::create_corpus_project;
use corpuswright_core::project::sources::{
    add_project_source_paths, add_project_source_paths_in_steps, load_project_source_manifest,
};
use corpuswright_core::support::steps::Steps;
use corpuswright_core::{CancellationToken, CleaningConfig};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::Path;
use std::rc::Rc;
use tempfile::{TempDir, tempdir};

fn corpus() -> (TempDir, Vec<DocumentRecord>) {
    let folder = tempdir().unwrap();
    for (name, text) in [
        (
            "a.txt",
            "Copyright of the invented archive\nEdition one\nThe cat saw the other cat.",
        ),
        (
            "b.txt",
            "Copyright of the invented archive\nEdition two\nA dog ran. The dog ran far.",
        ),
        (
            "c.html",
            "<p>Copyright of the invented archive</p><p>Edition three</p><p>No cat ran &amp; no dog.</p>",
        ),
        ("d.txt", ""),
        (
            "deep/a.txt",
            "Copyright of the invented archive\nEdition four\nCaf\u{e9} and cat, and the cat.",
        ),
    ] {
        let path = folder.path().join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    std::fs::write(folder.path().join("old.txt"), b"Caf\xe9 of the archive").unwrap();
    let records = scan_directory(folder.path()).unwrap().files;
    (folder, records)
}

/// Take every step, and say how many there were.
fn finish<T>(mut work: Steps<T>) -> (T, usize) {
    let mut steps = 1;
    loop {
        if let Some(answer) = work.step() {
            return (answer, steps);
        }
        steps += 1;
    }
}

fn read(record: &DocumentRecord) -> Result<AnalysisInputResolution, String> {
    Ok(resolve_analysis_input(
        record,
        &CleaningConfig::default(),
        |record, _| std::fs::read_to_string(&record.source_path).map_err(|error| error.to_string()),
        |_, _| Err("There is no other text.".to_string()),
    ))
}

#[test]
fn the_analysis_is_the_same() {
    let (_folder, records) = corpus();
    let options = || {
        AnalysisBuildEnvironment {
            built_at: "2026-12-28T00:00:00Z".to_string(),
            overview_context: CorpusOverviewContext::default(),
            udpipe_model_dir: None,
            language_overrides: Default::default(),
            annotation_cache_root: None,
        }
        .options("signature".to_string(), &CleaningConfig::default())
    };
    let mut told = Vec::new();
    let whole = build_analysis_corpus(
        &records,
        options(),
        &CancellationToken::new(),
        read,
        |progress| told.push(progress),
    )
    .unwrap();
    let heard = Rc::new(RefCell::new(Vec::new()));
    let ear = heard.clone();
    let texts = records.len();
    let (stepped, steps) = finish(Steps::new(async move {
        build_analysis_corpus_in_steps(&records, options(), read, |progress| {
            ear.borrow_mut().push(progress);
        })
        .await
    }));
    assert_eq!(format!("{whole:?}"), format!("{:?}", stepped.unwrap()));
    assert_eq!(told, *heard.borrow());
    assert!(steps > 2 * texts, "{steps} steps for {texts} texts");
}

#[test]
fn the_repeated_passages_are_the_same() {
    let (_folder, records) = corpus();
    let mut told = Vec::new();
    let whole = scan_repeated_passages(
        &records,
        &PassageScanConfig::default(),
        &CleaningConfig::default(),
        None,
        &CancellationToken::new(),
        |progress| told.push(format!("{progress:?}")),
    )
    .unwrap();
    assert!(!whole.passages.is_empty() || !whole.lines.is_empty());
    let heard = Rc::new(RefCell::new(Vec::new()));
    let ear = heard.clone();
    let texts = records.len();
    let (stepped, steps) = finish(Steps::new(async move {
        scan_repeated_passages_in_steps(
            &records,
            &PassageScanConfig::default(),
            &CleaningConfig::default(),
            None,
            |progress| ear.borrow_mut().push(format!("{progress:?}")),
        )
        .await
    }));
    assert_eq!(whole, stepped.unwrap());
    assert_eq!(told, *heard.borrow());
    assert!(steps > 3 * texts, "{steps} steps for {texts} texts");
}

fn files_below(folder: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut folders = vec![folder.to_path_buf()];
    while let Some(next) = folders.pop() {
        for entry in std::fs::read_dir(next).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else {
                let name = path
                    .strip_prefix(folder)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                files.insert(name, std::fs::read(path).unwrap());
            }
        }
    }
    files
}

/// The only thing of an export that is not of its corpus and of its settings.
fn without_time(mut files: BTreeMap<String, Vec<u8>>) -> BTreeMap<String, Vec<u8>> {
    let manifest = files.get_mut("manifest.json").unwrap();
    let lines: Vec<_> = std::str::from_utf8(manifest)
        .unwrap()
        .lines()
        .filter(|line| !line.contains("\"export_timestamp\""))
        .collect();
    *manifest = lines.join("\n").into_bytes();
    files
}

#[test]
fn the_export_has_the_files_of_the_folder() {
    let (_folder, records) = corpus();
    let target = tempdir().unwrap();
    let config = CleaningConfig {
        lowercase: true,
        remove_patterns: vec!["edition".to_string()],
        ..CleaningConfig::default()
    };
    let output = target.path().join("export");
    let report = export_corpus(
        &records,
        &output,
        &config,
        &ExportOptions::default(),
        None,
        None,
    )
    .unwrap();
    assert!(
        report.warnings_count > 0,
        "a text in another encoding has a warning"
    );

    let written = Rc::new(RefCell::new(BTreeMap::new()));
    let hand = written.clone();
    let texts = records.len();
    let (manifest, steps) = finish(Steps::new(async move {
        export_corpus_in_steps(
            &records,
            &config,
            &ExportOptions::default(),
            None,
            |path, contents| {
                let name = path.to_string_lossy().replace('\\', "/");
                assert!(hand.borrow_mut().insert(name, contents.to_vec()).is_none());
                Ok(())
            },
            |_, _| {},
        )
        .await
    }));
    assert_eq!(manifest.unwrap().files_exported, texts);
    assert_eq!(
        without_time(written.take()),
        without_time(files_below(&output))
    );
    assert_eq!(steps, texts + 1);
}

#[test]
fn files_are_registered_as_at_once_or_not_at_all() {
    let (folder, records) = corpus();
    let paths: Vec<_> = records
        .iter()
        .map(|record| record.source_path.clone())
        .collect();
    let project = |name: &str| {
        let root = folder.path().join(name);
        create_corpus_project(
            serde_json::from_value(serde_json::json!({
                "rootPath": root, "name": name, "language": "en", "description": null,
            }))
            .unwrap(),
        )
        .unwrap();
        root
    };
    let names = |root: &Path| -> Vec<_> {
        load_project_source_manifest(root)
            .unwrap()
            .sources
            .into_iter()
            .map(|source| (source.path, source.status))
            .collect()
    };
    let at_once = project("at-once");
    add_project_source_paths(&at_once, paths.clone()).unwrap();

    let stepped = project("stepped");
    let register = |paths: Vec<_>| {
        let root = stepped.clone();
        Steps::new(async move { add_project_source_paths_in_steps(&root, paths, |_, _| {}).await })
    };
    let mut dropped = register(paths.clone());
    for _ in 0..paths.len() {
        assert!(dropped.step().is_none());
    }
    drop(dropped);
    assert!(names(&stepped).is_empty());

    let (update, _) = finish(register(paths.clone()));
    assert_eq!(update.unwrap().added_count, paths.len());
    assert_eq!(names(&stepped), names(&at_once));
}
