use crate::corpus::DocumentType;
use crate::preparation::cleaning::CleaningConfig;
use crate::preparation::exclusions::ExportPreparationExclusions;
use crate::sources::decode::{DecodeStrategy, SourceEncoding};
use crate::text::tokenisation::TokenizationManifest;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[ts(export)]
pub struct ManifestFileRecord {
    pub source_path: PathBuf,
    pub relative_path: PathBuf,
    pub document_type: DocumentType,
    pub output_path: PathBuf,
    #[ts(type = "number")]
    pub source_size_bytes: u64,
    pub original_char_count: usize,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub applied_exclusion_ranges: Option<usize>,
    /// Speaker labels that stay in the text and are not counted by the application.
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub speaker_labels_not_counted: Option<usize>,
    pub processed_char_count: usize,
    pub source_hash_sha256: String,
    pub processed_hash_sha256: String,
    #[serde(default = "crate::sources::decode::decode_policy_version")]
    pub decode_policy_version: u32,
    #[serde(default)]
    pub detected_encoding: SourceEncoding,
    #[serde(default)]
    pub decode_strategy: DecodeStrategy,
    #[serde(default)]
    pub replacement_char_count: u32,
    pub warnings: Vec<String>,
    pub extraction_method: Option<String>,
    pub page_count: Option<usize>,
}

/// Speaker labels that stay in the exported texts and are not counted by the application.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[ts(export)]
pub struct ExportSpeakerLabels {
    pub labels: usize,
    pub texts: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, TS)]
#[ts(export)]
pub struct ExportManifest {
    pub app_name: String,
    pub app_version: Option<String>,
    pub export_timestamp: String,
    pub files_exported: usize,
    pub warnings_count: usize,
    pub cleaning_config: CleaningConfig,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub preparation_exclusions: Option<ExportPreparationExclusions>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub speaker_labels_not_counted: Option<ExportSpeakerLabels>,
    #[serde(default = "crate::sources::decode::decode_policy_version")]
    pub decode_policy_version: u32,
    #[serde(default)]
    pub tokenization: TokenizationManifest,
    /// Version of the rule that makes two forms one type. Absent from older manifests.
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub type_key_version: Option<u32>,
    pub files: Vec<ManifestFileRecord>,
}
