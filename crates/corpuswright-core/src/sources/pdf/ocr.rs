use crate::preparation::cleaning::PdfOcrQuality;
use pdfium_render::prelude::*;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, OnceLock, RwLock};

static PDFIUM_LIBRARY: OnceLock<Pdfium> = OnceLock::new();
static OCR_RESOURCE_DIR: LazyLock<RwLock<Option<PathBuf>>> = LazyLock::new(|| RwLock::new(None));

#[derive(Debug, Clone)]
pub struct OcrExtraction {
    pub text: String,
    pub page_texts: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct OcrPageExtraction {
    pub page_index: usize,
    pub text: String,
    pub warnings: Vec<String>,
    pub render_clamped: bool,
    pub error: Option<String>,
}

#[derive(Clone, Copy)]
struct OcrRenderPreset {
    dpi: f64,
    max_dimension: i32,
    max_pixels: u64,
}

// The three historical enum values remain deserialisable for old projects.
// Every new recognition uses the validated Balanced raster.
fn render_preset(_legacy_quality: PdfOcrQuality) -> OcrRenderPreset {
    OcrRenderPreset {
        dpi: 200.0,
        max_dimension: 3_200,
        max_pixels: 10_000_000,
    }
}

pub(super) fn render_config_for_page(
    page: &PdfPage<'_>,
    quality: PdfOcrQuality,
    page_number: usize,
) -> (PdfRenderConfig, Option<String>) {
    let preset = render_preset(quality);
    let page_width_points = f64::from(page.width().value).max(1.0);
    let page_height_points = f64::from(page.height().value).max(1.0);
    let desired_width = (page_width_points / 72.0 * preset.dpi).round().max(1.0);
    let desired_height = (page_height_points / 72.0 * preset.dpi).round().max(1.0);

    let dimension_scale = (f64::from(preset.max_dimension) / desired_width)
        .min(f64::from(preset.max_dimension) / desired_height)
        .min(1.0);
    let desired_pixels = desired_width * desired_height;
    let pixel_scale = if desired_pixels > preset.max_pixels as f64 {
        (preset.max_pixels as f64 / desired_pixels).sqrt()
    } else {
        1.0
    };
    let scale = dimension_scale.min(pixel_scale).min(1.0);

    let target_width = (desired_width * scale)
        .round()
        .max(1.0)
        .min(f64::from(preset.max_dimension)) as i32;
    let target_height = (desired_height * scale)
        .round()
        .max(1.0)
        .min(f64::from(preset.max_dimension)) as i32;

    let warning = if scale < 0.999 {
        Some(format!(
            "OCR render size was clamped on page {} from {}x{} to about {}x{} pixels to limit memory use.",
            page_number, desired_width as u64, desired_height as u64, target_width, target_height
        ))
    } else {
        None
    };

    let render_config = PdfRenderConfig::new()
        .set_target_size(target_width, target_height)
        .set_maximum_width(preset.max_dimension)
        .set_maximum_height(preset.max_dimension)
        .set_clear_color(PdfColor::WHITE);

    (render_config, warning)
}

/// Overrides the OCR/PDFium resource directory used by core extraction.
///
/// UI layers should call this during startup after resolving their packaged
/// resource directory. The core crate intentionally does not depend on Tauri.
pub fn set_ocr_resource_dir(path: impl Into<PathBuf>) -> anyhow::Result<()> {
    let path = path.into();
    if path.as_os_str().is_empty() {
        return Err(anyhow::anyhow!("OCR resource directory cannot be empty"));
    }

    let mut configured = OCR_RESOURCE_DIR
        .write()
        .map_err(|_| anyhow::anyhow!("OCR resource directory lock was poisoned"))?;
    *configured = Some(path);
    Ok(())
}

pub fn configured_ocr_resource_dir() -> Option<PathBuf> {
    OCR_RESOURCE_DIR.read().ok().and_then(|guard| guard.clone())
}

fn dedupe_paths(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut deduped = Vec::new();
    for path in paths {
        if !deduped.iter().any(|seen| seen == &path) {
            deduped.push(path);
        }
    }
    deduped
}

fn default_ocr_resource_candidates_from_exe(current_exe: Option<&Path>) -> Vec<PathBuf> {
    let mut paths = Vec::new();

    if let Some(current_exe) = current_exe {
        let exe_dir = current_exe.parent().unwrap_or_else(|| Path::new(""));
        paths.push(exe_dir.join("ocr"));
        paths.push(exe_dir.join("../../../resources/ocr"));
        paths.push(exe_dir.join("../../../../apps/desktop/src-tauri/resources/ocr"));
    }

    paths.push(PathBuf::from("resources/ocr"));
    paths.push(PathBuf::from("../../apps/desktop/src-tauri/resources/ocr"));
    paths.push(PathBuf::from("apps/desktop/src-tauri/resources/ocr"));

    paths
}

fn ocr_resource_candidates_with(
    configured: Option<PathBuf>,
    env_override: Option<PathBuf>,
    current_exe: Option<&Path>,
) -> Vec<PathBuf> {
    let mut paths = Vec::new();

    if let Some(path) = configured {
        paths.push(path);
    }
    if let Some(path) = env_override {
        paths.push(path);
    }

    paths.extend(default_ocr_resource_candidates_from_exe(current_exe));
    dedupe_paths(paths)
}

pub fn ocr_resource_candidates() -> Vec<PathBuf> {
    let configured = configured_ocr_resource_dir();
    let env_override = std::env::var_os("CORPUSWRIGHT_OCR_DIR").map(PathBuf::from);
    let current_exe = std::env::current_exe().ok();

    ocr_resource_candidates_with(configured, env_override, current_exe.as_deref())
}

pub fn pdfium_library_path_for_dir(dir: &Path) -> PathBuf {
    Pdfium::pdfium_platform_library_name_at_path(dir.to_string_lossy().as_ref())
}

pub fn pdfium_library_candidates() -> Vec<PathBuf> {
    ocr_resource_candidates()
        .into_iter()
        .map(|dir| pdfium_library_path_for_dir(&dir))
        .collect()
}

pub fn first_existing_pdfium_library() -> Option<PathBuf> {
    pdfium_library_candidates()
        .into_iter()
        .find(|path| path.is_file())
}

pub fn first_existing_ocr_model_dir() -> Option<PathBuf> {
    let languages = [
        crate::text::language::ProjectLanguage::En,
        crate::text::language::ProjectLanguage::Pt,
        crate::text::language::ProjectLanguage::Fr,
    ];
    let paths = languages
        .into_iter()
        .map(super::tesseract::Tesseract::bundled_paths)
        .collect::<Option<Vec<_>>>()?;
    let (binary, directory) = paths.first()?;
    paths
        .iter()
        .all(|(other_binary, other_directory)| {
            other_binary == binary && other_directory == directory
        })
        .then(|| directory.clone())
}

pub fn ocr_model_resources_available() -> bool {
    first_existing_ocr_model_dir().is_some()
}

/// Returns true if PDFium can be initialized on the current platform.
/// Useful for guarding tests that depend on the native PDFium library.
#[cfg(test)]
pub(crate) fn pdfium_available() -> bool {
    init_pdfium().is_ok()
}

pub fn init_pdfium() -> anyhow::Result<&'static Pdfium> {
    if let Some(p) = PDFIUM_LIBRARY.get() {
        return Ok(p);
    }

    static INIT_MUTEX: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _lock = INIT_MUTEX.lock().unwrap();

    if let Some(p) = PDFIUM_LIBRARY.get() {
        return Ok(p);
    }

    let mut attempted = Vec::new();
    for library_path in pdfium_library_candidates() {
        if !library_path.is_file() {
            attempted.push(format!("{} (missing)", library_path.display()));
            continue;
        }

        match Pdfium::bind_to_library(&library_path) {
            Ok(bindings) => {
                let pdfium = Pdfium::new(bindings);
                PDFIUM_LIBRARY
                    .set(pdfium)
                    .map_err(|_| anyhow::anyhow!("Failed to set PDFIUM_LIBRARY"))?;
                return Ok(PDFIUM_LIBRARY.get().unwrap());
            }
            Err(error) => {
                attempted.push(format!("{} ({:?})", library_path.display(), error));
            }
        }
    }

    let pdfium = Pdfium::new(Pdfium::bind_to_system_library().map_err(|error| {
        anyhow::anyhow!(
            "Failed to bind to PDFium; attempted bundled libraries [{}], then system library ({:?})",
            attempted.join("; "),
            error
        )
    })?);

    PDFIUM_LIBRARY
        .set(pdfium)
        .map_err(|_| anyhow::anyhow!("Failed to set PDFIUM_LIBRARY"))?;
    Ok(PDFIUM_LIBRARY.get().unwrap())
}

// Standalone diagnostics do not have a project language. The desktop's
// materialisation and page preview paths supply the project's language.
pub fn extract_text_via_ocr(
    bytes: &[u8],
    max_chars: Option<usize>,
    max_pages: Option<usize>,
    quality: PdfOcrQuality,
) -> anyhow::Result<OcrExtraction> {
    let engine = super::tesseract::Tesseract::bundled(crate::text::language::ProjectLanguage::En)?;
    let page_count =
        super::pdf_page_count(bytes).map_err(|error| anyhow::anyhow!(error.to_string()))?;
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let pages_to_process = max_pages.unwrap_or(page_count).min(page_count);
    let mut text = String::new();
    let mut page_texts = Vec::with_capacity(pages_to_process);
    let mut warnings = Vec::new();
    for index in 0..pages_to_process {
        if max_chars.is_some_and(|limit| text.chars().count() >= limit) {
            break;
        }
        let result = engine.recognise_pdf_page(bytes, index, quality, &cancel)?;
        warnings.extend(result.render_warning);
        let page = result.recognition.text.trim().to_owned();
        if !page.is_empty() {
            if !text.is_empty() {
                text.push_str("\n\n");
            }
            text.push_str(&page);
        }
        page_texts.push(page);
    }
    Ok(OcrExtraction {
        text,
        page_texts,
        warnings,
    })
}

/// Unscoped diagnostic range extraction. Project OCR uses the explicit
/// project-language engine and retains confidence through materialisation.
pub fn extract_page_range_via_ocr(
    bytes: &[u8],
    start_page_index: usize,
    requested_page_count: usize,
    quality: PdfOcrQuality,
) -> anyhow::Result<(usize, Vec<OcrPageExtraction>)> {
    let engine = super::tesseract::Tesseract::bundled(crate::text::language::ProjectLanguage::En)?;
    let page_count =
        super::pdf_page_count(bytes).map_err(|error| anyhow::anyhow!(error.to_string()))?;
    let end_page_index = start_page_index
        .saturating_add(requested_page_count)
        .min(page_count);
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let mut pages = Vec::with_capacity(end_page_index.saturating_sub(start_page_index));
    for page_index in start_page_index..end_page_index {
        match engine.recognise_pdf_page(bytes, page_index, quality, &cancel) {
            Ok(page) => {
                let render_clamped = page.render_warning.is_some();
                let mut warnings = page.render_warning.into_iter().collect::<Vec<_>>();
                let text = page.recognition.text.trim().to_owned();
                if text.is_empty() {
                    warnings.push(format!("OCR produced no text for page {}.", page_index + 1));
                }
                pages.push(OcrPageExtraction {
                    page_index,
                    text,
                    warnings,
                    render_clamped,
                    error: None,
                });
            }
            Err(error) => pages.push(OcrPageExtraction {
                page_index,
                text: String::new(),
                warnings: Vec::new(),
                render_clamped: false,
                error: Some(error.to_string()),
            }),
        }
    }
    Ok((page_count, pages))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_legacy_quality_values_render_at_the_balanced_preset() {
        for quality in [
            PdfOcrQuality::Fast,
            PdfOcrQuality::Balanced,
            PdfOcrQuality::HighQuality,
        ] {
            let preset = render_preset(quality);
            assert_eq!(preset.dpi, 200.0);
            assert_eq!(preset.max_dimension, 3_200);
            assert_eq!(preset.max_pixels, 10_000_000);
        }
    }

    #[test]
    fn configured_resource_dir_is_first_candidate() {
        let exe = Path::new("C:/Program Files/CorpusWright/corpuswright-desktop.exe");
        let configured = PathBuf::from("C:/Users/example/AppData/Local/CorpusWright/resources/ocr");
        let env_override = PathBuf::from("D:/override/ocr");

        let candidates =
            ocr_resource_candidates_with(Some(configured.clone()), Some(env_override), Some(exe));

        assert_eq!(candidates.first(), Some(&configured));
    }
}
