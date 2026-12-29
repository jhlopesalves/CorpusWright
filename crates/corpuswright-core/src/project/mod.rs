//! Defines project IPC contracts and the persisted source-inventory domain.
//!
//! Project source IDs, manifest versions, and ordering are stable storage contracts shared by
//! import, preparation, preview, and analysis orchestration.

pub mod batch;
pub mod exclusions;
pub mod file;
pub mod intake;
pub mod manifest;
pub mod recognition;
pub mod settings;
pub mod sources;
pub mod suspension;

use crate::text::language::ProjectLanguage;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Debug, Clone, Deserialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CreateCorpusProjectRequest {
    pub root_path: String,
    pub name: String,
    pub language: ProjectLanguage,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ActiveProject {
    pub name: String,
    pub root_path: String,
    pub manifest_path: String,
    pub project_version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub prepare_exclusions_digest: Option<String>,
    /// Version under which the project was created, and version of this application.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tokenizer_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub current_tokenizer_version: Option<String>,
    pub source_roots: Vec<String>,
    pub language: ProjectLanguage,
    pub description: Option<String>,
}
