//! Project and Prepare workspace runtime shared by native parity fixtures and WebAssembly.

use crate::{Workspace, argument, value};
use corpuswright_core::project::intake::inspect_project_intake;
use corpuswright_core::project::manifest::{
    create_corpus_project, initialise_folder_as_corpus_project, open_corpus_project,
    upgrade_project_language,
};
use serde_json::Value;

#[cfg(target_arch = "wasm32")]
use {serde_json::json, std::path::Path, wasm_bindgen::prelude::*};

pub struct AppWorkspace {
    analysis: Workspace,
}

impl Default for AppWorkspace {
    fn default() -> Self {
        Self::new()
    }
}

impl AppWorkspace {
    pub fn new() -> Self {
        Self {
            analysis: Workspace::new("en").expect("english language is valid"),
        }
    }

    pub fn command(&mut self, name: &str, args: &Value, built_at: &str) -> Result<Value, String> {
        match name {
            "set_window_titlebar_color"
            | "cancel_analysis_build_command"
            | "cancel_pdf_intake_materialization_command"
            | "cancel_repeated_artifacts_command" => Ok(Value::Null),

            "inspect_project_intake_command" => {
                value(inspect_project_intake(argument(args, "paths")?)?)
            }
            "create_corpus_project_command" => {
                value(create_corpus_project(argument(args, "request")?)?)
            }
            "open_corpus_project_command" => {
                value(open_corpus_project(&argument::<String>(args, "path")?)?)
            }
            "initialise_folder_as_corpus_project_command" => value(
                initialise_folder_as_corpus_project(argument(args, "request")?)?,
            ),
            "upgrade_project_language_command" => value(upgrade_project_language(
                &argument::<String>(args, "path")?,
                argument(args, "language")?,
            )?),
            _ => self.analysis.command(name, args, built_at),
        }
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub struct BrowserAppWorkspace {
    inner: AppWorkspace,
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl BrowserAppWorkspace {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: AppWorkspace::new(),
        }
    }

    pub fn clear_fs(&mut self) {
        corpuswright_core::support::fs::memory::clear();
        self.inner = AppWorkspace::new();
    }

    pub fn seed_file(&self, path: &str, bytes: &[u8]) {
        corpuswright_core::support::fs::memory::seed_file(Path::new(path), bytes.to_vec());
    }

    pub fn read_file(&self, path: &str) -> Result<Vec<u8>, JsValue> {
        corpuswright_core::support::fs::memory::get_file(Path::new(path))
            .ok_or_else(|| JsValue::from_str(&format!("File not found: {path}")))
    }

    pub fn remove_tree_clean(&self, prefix: &str) {
        corpuswright_core::support::fs::memory::remove_tree_clean(Path::new(prefix));
    }

    pub fn list_files(&self, prefix: &str) -> String {
        let files: Vec<String> =
            corpuswright_core::support::fs::memory::list_files(Path::new(prefix))
                .into_iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
        serde_json::to_string(&files).unwrap_or_else(|_| "[]".to_string())
    }

    pub fn take_dirty_paths(&self) -> String {
        let entries: Vec<Value> = corpuswright_core::support::fs::memory::take_dirty()
            .into_iter()
            .map(|(path, exists)| {
                json!({
                    "path": path.to_string_lossy(),
                    "exists": exists,
                })
            })
            .collect();
        serde_json::to_string(&entries).unwrap_or_else(|_| "[]".to_string())
    }

    /// The number and the size of the files below a path.
    pub fn usage(&self, prefix: &str) -> String {
        use corpuswright_core::support::fs;
        let files = fs::memory::list_files(Path::new(prefix));
        let bytes: u64 = files
            .iter()
            .filter_map(|path| fs::metadata(path).ok())
            .map(|file| file.len)
            .sum();
        json!({ "files": files.len(), "bytes": bytes }).to_string()
    }

    pub fn command(
        &mut self,
        name: &str,
        arguments: &str,
        built_at: &str,
    ) -> Result<String, JsValue> {
        let args: Value = serde_json::from_str(arguments)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        self.inner
            .command(name, &args, built_at)
            .and_then(|value| serde_json::to_string(&value).map_err(|error| error.to_string()))
            .map_err(|error| JsValue::from_str(&error))
    }
}

#[cfg(target_arch = "wasm32")]
impl Default for BrowserAppWorkspace {
    fn default() -> Self {
        Self::new()
    }
}
