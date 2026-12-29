//! Cancellable desktop requests for the shared Key words analysis.
use super::state::AnalysisState;
use crate::runtime::sync::lock_recover;
use corpuswright_core::analysis::{
    KeynessChanceResult, KeynessPartQuery, KeynessPartResult, KeynessPartsQuery,
    KeynessPartsResult, KeynessPreviewsQuery, KeynessPreviewsResult, KeynessQuery, KeynessResult,
    KeynessWordQuery, KeynessWordResult, query_keyness, query_keyness_chance, query_keyness_part,
    query_keyness_parts, query_keyness_previews, query_keyness_word,
};
use corpuswright_core::{CancellationToken, CleaningConfig};
use std::sync::Mutex;

#[derive(Default)]
pub(crate) struct KeynessState {
    comparison: Mutex<CancellationToken>,
    chance: Mutex<CancellationToken>,
    word: Mutex<CancellationToken>,
    previews: Mutex<CancellationToken>,
}

fn begin(slot: &Mutex<CancellationToken>) -> CancellationToken {
    let mut current = lock_recover(slot, "keyness request");
    current.cancel();
    *current = CancellationToken::new();
    current.clone()
}

impl KeynessState {
    fn cancel(&self) {
        for slot in [&self.comparison, &self.chance, &self.word, &self.previews] {
            lock_recover(slot, "keyness request").cancel();
        }
    }
}

#[tauri::command]
pub(crate) fn cancel_keyness_command(state: tauri::State<'_, KeynessState>) {
    state.cancel();
}

#[tauri::command]
pub(crate) async fn query_keyness_command(
    query: KeynessQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
    state: tauri::State<'_, KeynessState>,
) -> Result<KeynessResult, String> {
    state.cancel();
    let cancel = begin(&state.comparison);
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_keyness(&corpus, &query, &cancel))
        .await
        .map_err(|error| format!("Key words query failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn query_keyness_chance_command(
    query: KeynessQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
    state: tauri::State<'_, KeynessState>,
) -> Result<KeynessChanceResult, String> {
    let cancel = begin(&state.chance);
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_keyness_chance(&corpus, &query, &cancel))
        .await
        .map_err(|error| format!("Key words chance query failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn query_keyness_word_command(
    query: KeynessWordQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
    state: tauri::State<'_, KeynessState>,
) -> Result<KeynessWordResult, String> {
    let cancel = begin(&state.word);
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_keyness_word(&corpus, &query, &cancel))
        .await
        .map_err(|error| format!("Key word query failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn query_keyness_previews_command(
    query: KeynessPreviewsQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
    state: tauri::State<'_, KeynessState>,
) -> Result<KeynessPreviewsResult, String> {
    let cancel = begin(&state.previews);
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_keyness_previews(&corpus, &query, &cancel))
        .await
        .map_err(|error| format!("Key word previews failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn query_keyness_parts_command(
    query: KeynessPartsQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<KeynessPartsResult, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_keyness_parts(&corpus, &query))
        .await
        .map_err(|error| format!("Key parts of speech query failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn query_keyness_part_command(
    query: KeynessPartQuery,
    cleaning_config: CleaningConfig,
    analysis: tauri::State<'_, AnalysisState>,
) -> Result<KeynessPartResult, String> {
    let corpus = analysis.corpus(&cleaning_config)?;
    tauri::async_runtime::spawn_blocking(move || query_keyness_part(&corpus, &query))
        .await
        .map_err(|error| format!("Key part of speech query failed: {error}"))?
}
