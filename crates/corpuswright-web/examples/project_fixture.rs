//! Native project and Prepare fixture driver for byte-for-byte parity checks.

use corpuswright_core::CleaningConfig;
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
    responses.insert("load_project_source_records_command", loaded);
    let default_cfg = CleaningConfig::default();
    let original_texts = read_all_texts(&ws, &staged, &default_cfg, false);
    let processed_before = read_all_texts(&ws, &staged, &default_cfg, true);

    // Simulated reload reading persisted files from disk.
    let mut reloaded_ws = AppWorkspace::new();
    let reopened = call(
        &mut reloaded_ws,
        "open_corpus_project_command",
        json!({ "path": root_str }),
    );
    let mut output = json!({
        "responses": responses,
        "originalTexts": original_texts,
        "processedTextsBefore": processed_before,
        "reopened": reopened,
    });
    normalise(&mut output, &root_str, &src_str);
    println!("{}", serde_json::to_string(&output).unwrap());
    let _ = std::fs::remove_dir_all(&base);
}
