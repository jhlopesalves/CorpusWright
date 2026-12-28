//! Native project and Prepare fixture driver for byte-for-byte parity checks.

use corpuswright_core::CleaningConfig;
use corpuswright_core::export::{ExportOptions, export_corpus};
use corpuswright_core::project::exclusions::bind_project_preparation;
use corpuswright_core::project::manifest::load_project_source_records;
use corpuswright_core::sources::cache::ExtractionCache;
use corpuswright_web::app::AppWorkspace;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::PathBuf;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InputFile {
    relative_path: String,
    bytes: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureInput {
    project_name: String,
    language: String,
    description: Option<String>,
    files: Vec<InputFile>,
    search_query: String,
}

fn normalise(value: &mut Value, root: &str, sources_root: &str) {
    match value {
        Value::String(s) => {
            if !sources_root.is_empty() && s.contains(sources_root) {
                *s = s.replace(sources_root, "<SOURCES>");
            }
            if !root.is_empty() && s.contains(root) {
                *s = s.replace(root, "<ROOT>");
            }
        }
        Value::Array(items) => {
            for item in items {
                normalise(item, root, sources_root);
            }
        }
        Value::Object(map) => {
            for (key, val) in map.iter_mut() {
                if matches!(
                    key.as_str(),
                    "created_at" | "updated_at" | "added_at" | "last_checked_at" | "builtAt"
                ) && val.is_string()
                {
                    *val = Value::String("<TIME>".to_string());
                } else {
                    normalise(val, root, sources_root);
                }
            }
        }
        _ => {}
    }
}

fn call(ws: &mut AppWorkspace, name: &str, args: Value) -> Value {
    ws.command(name, &args, "2026-12-27T00:00:00Z")
        .unwrap_or_else(|error| panic!("{name} failed: {error}"))
}

fn read_all_texts(
    ws: &AppWorkspace,
    paths: &[(String, PathBuf)],
    config: &CleaningConfig,
    processed: bool,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for (rel, path) in paths {
        let text = ws
            .read_document_text(path, config, processed)
            .unwrap_or_else(|error| {
                panic!("read_document_text({rel}, {processed}) failed: {error}")
            });
        out.insert(rel.clone(), text);
    }
    out
}

fn main() {
    let mut stdin_buf = String::new();
    std::io::stdin().read_to_string(&mut stdin_buf).unwrap();
    let input: FixtureInput = serde_json::from_str(&stdin_buf).unwrap();

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let base = std::env::temp_dir().join(format!(
        "corpuswright-project-parity-{}-{nanos}",
        std::process::id()
    ));
    let project_root = base.join("project");
    std::fs::create_dir_all(&project_root).unwrap();
    let project_root = project_root.canonicalize().unwrap();
    let sources_root = project_root.join("sources");
    std::fs::create_dir_all(&sources_root).unwrap();

    let mut staged: Vec<(String, PathBuf)> = Vec::new();
    for file in &input.files {
        let dest = sources_root.join(&file.relative_path);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(&dest, &file.bytes).unwrap();
        staged.push((file.relative_path.clone(), dest.canonicalize().unwrap()));
    }

    let sources_root = sources_root.canonicalize().unwrap();
    let root_str = project_root.to_string_lossy().into_owned();
    let src_str = sources_root.to_string_lossy().into_owned();
    let paths: Vec<String> = staged
        .iter()
        .map(|(_, p)| p.to_string_lossy().into_owned())
        .collect();

    let mut ws = AppWorkspace::new();
    let mut responses = BTreeMap::new();

    responses.insert(
        "inspect_project_intake_command",
        call(
            &mut ws,
            "inspect_project_intake_command",
            json!({ "paths": [src_str] }),
        ),
    );
    responses.insert(
        "create_corpus_project_command",
        call(
            &mut ws,
            "create_corpus_project_command",
            json!({
                "request": {
                    "rootPath": root_str,
                    "name": input.project_name,
                    "language": input.language,
                    "description": input.description,
                }
            }),
        ),
    );
    responses.insert(
        "fast_import_project_source_files_command",
        call(
            &mut ws,
            "fast_import_project_source_files_command",
            json!({ "rootPath": root_str, "paths": paths }),
        ),
    );
    responses.insert(
        "query_project_sources_command",
        call(
            &mut ws,
            "query_project_sources_command",
            json!({
                "rootPath": root_str,
                "query": "",
                "statusFilter": null,
                "kindFilter": null,
                "offset": 0,
                "limit": 100,
            }),
        ),
    );
    let loaded = call(
        &mut ws,
        "load_project_source_records_command",
        json!({ "rootPath": root_str }),
    );
    let corpus_version = loaded["corpusVersion"].as_u64().unwrap();
    responses.insert("load_project_source_records_command", loaded);
    responses.insert(
        "read_prepare_settings_command",
        call(
            &mut ws,
            "read_prepare_settings_command",
            json!({ "rootPath": root_str }),
        ),
    );

    let default_cfg = CleaningConfig::default();
    responses.insert(
        "preparation_text_summaries_command",
        call(
            &mut ws,
            "preparation_text_summaries_command",
            json!({
                "sourcePaths": paths,
                "corpusVersion": corpus_version,
                "cleaningConfig": default_cfg,
                "exclusions": [],
            }),
        ),
    );
    let passages = call(
        &mut ws,
        "scan_repeated_passages_command",
        json!({
            "sourcePaths": paths,
            "corpusVersion": corpus_version,
            "cleaningConfig": default_cfg,
            "config": { "minimumTexts": 3, "memoryCeilingBytes": 1_288_490_188u64 },
        }),
    );
    responses.insert("scan_repeated_passages_command", passages.clone());
    responses.insert(
        "cleaning_rule_effect_command",
        call(
            &mut ws,
            "cleaning_rule_effect_command",
            json!({
                "sourcePaths": paths,
                "corpusVersion": corpus_version,
                "cleaningConfig": default_cfg,
                "rule": "lowercase",
                "exclusions": [],
            }),
        ),
    );
    responses.insert(
        "preparation_literal_counts_command",
        call(
            &mut ws,
            "preparation_literal_counts_command",
            json!({
                "sourcePaths": paths,
                "corpusVersion": corpus_version,
                "cleaningConfig": default_cfg,
            }),
        ),
    );
    responses.insert(
        "speaker_labels_command",
        call(
            &mut ws,
            "speaker_labels_command",
            json!({
                "sourcePaths": paths,
                "corpusVersion": corpus_version,
                "cleaningConfig": default_cfg,
            }),
        ),
    );
    responses.insert(
        "preparation_blocks_command",
        call(
            &mut ws,
            "preparation_blocks_command",
            json!({
                "sourcePath": paths[0],
                "corpusVersion": corpus_version,
                "cleaningConfig": default_cfg,
                "ranges": [],
            }),
        ),
    );

    let original_texts = read_all_texts(&ws, &staged, &default_cfg, false);
    let processed_before = read_all_texts(&ws, &staged, &default_cfg, true);

    let mut active_cfg = CleaningConfig {
        lowercase: true,
        ..CleaningConfig::default()
    };
    call(
        &mut ws,
        "save_prepare_settings_command",
        json!({ "rootPath": root_str, "cleaningConfig": active_cfg }),
    );

    let text_paths = passages["texts"].as_array().unwrap();
    let candidate = passages["passages"]
        .as_array()
        .and_then(|arr| arr.first())
        .or_else(|| passages["lines"].as_array().and_then(|arr| arr.first()))
        .expect("fixture must contain a repeated passage or line candidate");
    let mut grouped: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for place in candidate["places"].as_array().unwrap() {
        let idx = place["text"].as_u64().unwrap() as usize;
        let p = text_paths[idx].as_str().unwrap().to_string();
        grouped.entry(p).or_default().push(json!({
            "start": place["start"],
            "end": place["end"],
        }));
    }
    let exclusions: Vec<Value> = grouped
        .into_iter()
        .map(|(source_path, ranges)| json!({ "sourcePath": source_path, "ranges": ranges }))
        .collect();

    let replaced = call(
        &mut ws,
        "replace_prepare_exclusions_command",
        json!({
            "rootPath": root_str,
            "exclusions": exclusions,
            "cleaningConfig": active_cfg,
        }),
    );
    active_cfg.prepare_exclusions_digest = replaced["digest"].as_str().map(ToOwned::to_owned);
    responses.insert("replace_prepare_exclusions_command", replaced);

    let processed_after = read_all_texts(&ws, &staged, &active_cfg, true);
    let all = json!({ "allDocuments": true, "ids": [], "excludedIds": [] });
    responses.insert(
        "build_analysis_corpus_command",
        call(
            &mut ws,
            "build_analysis_corpus_command",
            json!({
                "request": {
                    "indices": null,
                    "corpusVersion": corpus_version,
                    "buildSignature": "parity-a",
                    "cleaningConfig": active_cfg,
                }
            }),
        ),
    );
    responses.insert(
        "query_corpus_profile_command",
        call(
            &mut ws,
            "query_corpus_profile_command",
            json!({ "cleaningConfig": active_cfg }),
        ),
    );
    responses.insert(
        "query_document_groups_command",
        call(
            &mut ws,
            "query_document_groups_command",
            json!({ "cleaningConfig": active_cfg }),
        ),
    );
    responses.insert(
        "query_frequency_list_command",
        call(
            &mut ws,
            "query_frequency_list_command",
            json!({
                "cleaningConfig": active_cfg,
                "query": {
                    "selection": all,
                    "query": "",
                    "matchMode": "contains",
                    "minimumFrequency": 1,
                    "tokenClass": "all",
                    "hideStopwords": false,
                    "groupBy": "surface",
                    "caseFold": true,
                    "language": input.language,
                    "posFilter": null,
                    "sortKey": "frequency",
                    "sortDirection": "desc",
                    "offset": 0,
                    "limit": 30,
                },
            }),
        ),
    );
    responses.insert(
        "search_concordance_command",
        call(
            &mut ws,
            "search_concordance_command",
            json!({
                "cleaningConfig": active_cfg,
                "query": {
                    "selection": all,
                    "query": input.search_query,
                    "windowTokens": 5,
                    "offset": 0,
                    "limit": 20,
                    "includeRows": true,
                    "includeDistribution": true,
                    "distributionLimit": 20,
                    "sortKeys": ["right1", "left1"],
                },
            }),
        ),
    );

    let settings_file =
        std::fs::read_to_string(project_root.join(".corpuswright/prepare-settings.json")).unwrap();
    let exclusions_file =
        std::fs::read_to_string(project_root.join(".corpuswright/prepare-exclusions.json"))
            .unwrap();

    // Simulated reload reading persisted files from disk.
    let mut reloaded_ws = AppWorkspace::new();
    let reopened = call(
        &mut reloaded_ws,
        "open_corpus_project_command",
        json!({ "path": root_str }),
    );
    let reopened_settings = call(
        &mut reloaded_ws,
        "read_prepare_settings_command",
        json!({ "rootPath": root_str }),
    );
    let mut reloaded_cfg: CleaningConfig =
        serde_json::from_value(reopened_settings.clone()).unwrap();
    let reloaded_corpus = call(
        &mut reloaded_ws,
        "load_project_source_records_command",
        json!({ "rootPath": root_str }),
    );
    let reloaded_ver = reloaded_corpus["corpusVersion"].as_u64().unwrap();
    let reloaded_exclusions = call(
        &mut reloaded_ws,
        "read_prepare_exclusions_command",
        json!({ "rootPath": root_str, "cleaningConfig": reloaded_cfg }),
    );
    reloaded_cfg.prepare_exclusions_digest = reloaded_exclusions["digest"]
        .as_str()
        .map(ToOwned::to_owned);
    let processed_reload = read_all_texts(&reloaded_ws, &staged, &reloaded_cfg, true);
    let reloaded_overview = call(
        &mut reloaded_ws,
        "build_analysis_corpus_command",
        json!({
            "request": {
                "indices": null,
                "corpusVersion": reloaded_ver,
                "buildSignature": "parity-a-reload",
                "cleaningConfig": reloaded_cfg,
            }
        }),
    );

    // The folder that the desktop application writes.
    let export_root = base.join("export");
    let records = load_project_source_records(&root_str).unwrap().files;
    let cache = ExtractionCache::new();
    bind_project_preparation(&project_root, &records, &cache, None).unwrap();
    export_corpus(
        &records,
        &export_root,
        &active_cfg,
        &ExportOptions::default(),
        None,
        Some(&cache),
    )
    .unwrap();
    let mut exported = BTreeMap::new();
    let mut folders = vec![export_root.clone()];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else {
                let name = path.strip_prefix(&export_root).unwrap();
                exported.insert(
                    name.to_string_lossy().replace('\\', "/"),
                    std::fs::read_to_string(&path).unwrap(),
                );
            }
        }
    }

    let mut output = json!({
        "exported": exported,
        "responses": responses,
        "originalTexts": original_texts,
        "processedTextsBefore": processed_before,
        "processedTextsAfter": processed_after,
        "processedTextsAfterReload": processed_reload,
        "reopened": reopened,
        "reopenedSettings": reopened_settings,
        "reloadedExclusions": reloaded_exclusions,
        "reloadedOverview": reloaded_overview,
        "settingsFile": settings_file,
        "exclusionsFile": exclusions_file,
    });
    normalise(&mut output, &root_str, &src_str);
    println!("{}", serde_json::to_string(&output).unwrap());
    let _ = std::fs::remove_dir_all(&base);
}
