//! Commands of the Speakers screen of Prepare that read the texts and change nothing.
use crate::features::corpus::state::CorpusState;
use corpuswright_core::CleaningConfig;
use corpuswright_core::preparation::speaker_labels::{
    SpeakerLabelPlaces, TextSpeakerLabels, WrittenSpeakerLabels, speaker_label_places,
    speaker_labels_of_texts, written_speaker_labels,
};
use corpuswright_core::sources::cache::ExtractionCache;
use std::path::PathBuf;

#[tauri::command(async)]
pub(crate) fn speaker_labels_command(
    source_paths: Vec<PathBuf>,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<Vec<TextSpeakerLabels>, String> {
    let records = corpus.records_for_paths(source_paths, corpus_version)?;
    speaker_labels_of_texts(&records, &cleaning_config, Some(&*cache))
}

#[tauri::command(async)]
pub(crate) fn speaker_label_places_command(
    source_path: PathBuf,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<SpeakerLabelPlaces, String> {
    let records = corpus.records_for_paths(vec![source_path], corpus_version)?;
    let record = records
        .first()
        .ok_or_else(|| "Text is not in the current corpus.".to_string())?;
    speaker_label_places(record, &cleaning_config, Some(&*cache))
}

#[tauri::command(async)]
pub(crate) fn written_speaker_labels_command(
    source_paths: Vec<PathBuf>,
    source_path: PathBuf,
    written: String,
    corpus_version: u64,
    cleaning_config: CleaningConfig,
    corpus: tauri::State<'_, CorpusState>,
    cache: tauri::State<'_, ExtractionCache>,
) -> Result<Vec<WrittenSpeakerLabels>, String> {
    let records = corpus.records_for_paths(source_paths, corpus_version)?;
    written_speaker_labels(
        &records,
        &source_path,
        &written,
        &cleaning_config,
        Some(&*cache),
    )
}
