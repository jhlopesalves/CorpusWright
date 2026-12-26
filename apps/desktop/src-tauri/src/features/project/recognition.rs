use super::{ProjectSourceInventoryState, validated_project_root};
use crate::runtime::cancellation::ActiveCancellation;
use crate::runtime::sync::lock_recover;
use corpuswright_core::project::recognition::{RecognisedSource, recognise_project_sources};
use corpuswright_core::sources::pdf::recognition::PdfKind;
use std::sync::Mutex;
use tauri::{Emitter, Window};

#[derive(Default)]
pub(crate) struct FileRecognitionState {
    cancel: ActiveCancellation,
    operation: Mutex<()>,
}

#[tauri::command(async)]
pub(crate) fn recognise_project_files_command(
    window: Window,
    root_path: String,
    request_id: String,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
    state: tauri::State<'_, FileRecognitionState>,
) -> Result<Vec<RecognisedSource>, String> {
    let root = validated_project_root(&root_path)?;
    let sources = inventory.with_manifest(&root, |manifest| manifest.sources.clone())?;
    state.cancel.run(|token| {
        let _operation = lock_recover(&state.operation, "file recognition");
        recognise_project_sources(
            &root,
            &sources,
            token,
            |files, total_files, page, total_pages| {
                let _ = window.emit(
                    "file-recognition-progress",
                    serde_json::json!({
                        "request_id":request_id,
                        "files":files,
                        "total_files":total_files,
                        "page":page,
                        "total_pages":total_pages,
                    }),
                );
            },
            |record| {
                let _ = window.emit(
                    "file-recognition-completed",
                    serde_json::json!({
                        "request_id":request_id,
                        "source":record,
                    }),
                );
            },
        )
    })
}

#[tauri::command]
pub(crate) fn cancel_file_recognition_command(state: tauri::State<'_, FileRecognitionState>) {
    state.cancel.cancel();
}

#[tauri::command(async)]
pub(crate) fn move_recognised_source_command(
    root_path: String,
    source_id: String,
    moved_to: Option<PdfKind>,
    inventory: tauri::State<'_, ProjectSourceInventoryState>,
    state: tauri::State<'_, FileRecognitionState>,
) -> Result<RecognisedSource, String> {
    let root = validated_project_root(&root_path)?;
    if inventory.source_by_id(&root, &source_id)?.is_none() {
        return Err("Source is not in the project.".to_owned());
    }
    let _operation = lock_recover(&state.operation, "file recognition");
    let result = corpuswright_core::project::batch::move_file_batch(&root, &source_id, moved_to)?;
    inventory.replace(
        &root,
        corpuswright_core::project::sources::load_project_source_manifest(&root)?,
    );
    Ok(result)
}
