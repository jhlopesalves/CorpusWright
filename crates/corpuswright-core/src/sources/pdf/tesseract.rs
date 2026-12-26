//! Offline OCR subprocess boundary. PDF rendering and project persistence remain
//! the responsibility of the caller.

use super::{PDFIUM_LOCK, ocr};
use crate::preparation::cleaning::PdfOcrQuality;
use crate::text::language::ProjectLanguage;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const ENGINE: &str = "tesseract";
const VERSION: &str = "5.5.6";
// The shared renderer rounds both target dimensions to integer pixels.
// Allow at most one extra pixel per dimension without changing its raster.
const MAX_DIMENSION: usize = 4096;
const MAX_PIXELS: usize = 14_000_000 + 2 * MAX_DIMENSION + 1;
const POLL_INTERVAL: Duration = Duration::from_millis(20);
const PAGE_TIMEOUT: Duration = Duration::from_secs(180);

/// Identifies the exact model used, including any removed dictionary components.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OcrModelIdentity {
    pub engine: String,
    pub engine_version: String,
    pub model: String,
    pub model_sha256: String,
}

/// Confidence in the original 0–100 scale, stored at six decimal places.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OcrWordConfidence {
    pub text: String,
    pub block: u32,
    pub paragraph: u32,
    pub line: u32,
    pub word: u32,
    pub confidence_millionths: u32,
}

/// Mark words strictly below 80 on the original 0–100 confidence scale.
pub const OCR_UNCERTAIN_CONFIDENCE_MILLIONTHS: u32 = 80_000_000;

impl OcrWordConfidence {
    pub fn is_uncertain(&self) -> bool {
        self.confidence_millionths < OCR_UNCERTAIN_CONFIDENCE_MILLIONTHS
    }
}

/// One recognised page; text is the engine's text output, not TSV reconstruction.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OcrRecognition {
    pub text: String,
    pub identity: OcrModelIdentity,
    pub words: Vec<OcrWordConfidence>,
    #[serde(default)]
    pub positions: Vec<OcrWordPosition>,
}

/// Original TSV positions in the raster used for recognition.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct OcrWordPosition {
    pub left: u32,
    pub top: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
pub struct Tesseract {
    executable: PathBuf,
    tessdata: PathBuf,
    identity: OcrModelIdentity,
}

/// Page-local thresholding avoids treating grey paper as black when the
/// page includes a bright scanning border.
#[derive(Clone, Copy)]
enum ThresholdMethod {
    #[cfg(test)]
    GlobalOtsu,
    Sauvola,
}

impl ThresholdMethod {
    fn argument(self) -> &'static str {
        match self {
            #[cfg(test)]
            Self::GlobalOtsu => "thresholding_method=0",
            Self::Sauvola => "thresholding_method=2",
        }
    }
}

pub(super) fn raster_dpi(height: u32, page_height_points: f64) -> u32 {
    // PDF dimensions are in points. Use the actual rendered height rather
    // than the requested 200 dpi, since large pages are clamped.
    (f64::from(height) * 72.0 / page_height_points.max(1.0))
        .round()
        .max(1.0) as u32
}

fn model_name(language: ProjectLanguage) -> &'static str {
    match language {
        ProjectLanguage::En => "eng",
        ProjectLanguage::Pt => "por",
        ProjectLanguage::Fr => "fra",
    }
}

/// Recognised PDF page and rendering metadata.
#[derive(Debug, Clone)]
pub struct RecognisedPdfPage {
    pub recognition: OcrRecognition,
    pub render_warning: Option<String>,
    pub raster_width: u32,
    pub raster_height: u32,
}

impl Tesseract {
    /// Resolve the bundled sidecar beside the application's executable and the
    /// corresponding model directory. The resource-directory candidate also
    /// permits explicit development staging without searching PATH.
    pub fn bundled(language: ProjectLanguage) -> anyhow::Result<Self> {
        let (binary, data) = Self::bundled_paths(language).ok_or_else(|| {
            anyhow::anyhow!("Bundled Tesseract executable or language model is missing")
        })?;
        Self::new(&binary, &data, language)
    }

    pub(super) fn bundled_paths(language: ProjectLanguage) -> Option<(PathBuf, PathBuf)> {
        let name = if cfg!(windows) {
            "ocr-tesseract.exe"
        } else {
            "ocr-tesseract"
        };
        let adjacent = std::env::current_exe()
            .ok()
            .and_then(|path| path.parent().map(|parent| parent.join(name)));
        let staged_name = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("windows", "x86_64") => Some("ocr-tesseract-x86_64-pc-windows-msvc.exe"),
            ("linux", "x86_64") => Some("ocr-tesseract-x86_64-unknown-linux-gnu"),
            ("macos", "x86_64") => Some("ocr-tesseract-x86_64-apple-darwin"),
            ("macos", "aarch64") => Some("ocr-tesseract-aarch64-apple-darwin"),
            _ => None,
        };
        for directory in ocr::ocr_resource_candidates() {
            let data = directory.join("tessdata");
            if !data
                .join(format!("{}.traineddata", model_name(language)))
                .is_file()
            {
                continue;
            }
            if let Some(binary) = adjacent.as_ref().filter(|path| path.is_file()) {
                return Some((binary.clone(), data));
            }
            let binary = directory.join(name);
            if binary.is_file() {
                return Some((binary, data));
            }
            // Development staging uses Tauri's target-suffixed sidecar.
            if let Some(staged) = staged_name
                && let Some(tauri) = directory.parent().and_then(Path::parent)
            {
                let binary = tauri.join("binaries").join(staged);
                if binary.is_file() {
                    return Some((binary, data));
                }
            }
        }
        None
    }

    /// Render only the requested page under the existing PDFium lock, then
    /// release that lock before invoking the independent OCR process.
    pub fn recognise_pdf_page(
        &self,
        bytes: &[u8],
        page_index: usize,
        quality: PdfOcrQuality,
        cancel: &AtomicBool,
    ) -> anyhow::Result<RecognisedPdfPage> {
        self.recognise_pdf_page_with_method(
            bytes,
            page_index,
            quality,
            cancel,
            ThresholdMethod::Sauvola,
        )
    }

    fn recognise_pdf_page_with_method(
        &self,
        bytes: &[u8],
        page_index: usize,
        quality: PdfOcrQuality,
        cancel: &AtomicBool,
        method: ThresholdMethod,
    ) -> anyhow::Result<RecognisedPdfPage> {
        ensure_not_cancelled(cancel)?;
        let pdfium = ocr::init_pdfium()?;
        let (image, page_height_points, render_warning) = {
            let _lock = PDFIUM_LOCK
                .lock()
                .map_err(|_| anyhow::anyhow!("PDFium lock poisoned"))?;
            let document = pdfium.load_pdf_from_byte_slice(bytes, None)?;
            let page = document.pages().get(page_index.try_into()?)?;
            let (configuration, warning) =
                ocr::render_config_for_page(&page, quality, page_index + 1);
            let bitmap = page.render_with_config(&configuration)?;
            (
                bitmap.as_image()?.into_luma8(),
                f64::from(page.height().value),
                warning,
            )
        };
        let (width, height) = image.dimensions();
        let recognition = self.recognise(
            image.as_raw(),
            width,
            height,
            raster_dpi(height, page_height_points),
            method,
            cancel,
        )?;
        Ok(RecognisedPdfPage {
            recognition,
            render_warning,
            raster_width: width,
            raster_height: height,
        })
    }

    /// Resolve a packaged executable and model directory. Never search PATH.
    pub fn new(
        executable: &Path,
        tessdata: &Path,
        language: ProjectLanguage,
    ) -> anyhow::Result<Self> {
        let executable = executable.canonicalize()?;
        anyhow::ensure!(executable.is_file(), "OCR executable is not a file");
        let tessdata = tessdata.canonicalize()?;
        let mut command = Command::new(&executable);
        hide_console(&mut command);
        let version = command.arg("--version").stdin(Stdio::null()).output()?;
        anyhow::ensure!(
            version.status.success()
                && String::from_utf8_lossy(&version.stdout).lines().next()
                    == Some("tesseract 5.5.6"),
            "Unexpected Tesseract executable version"
        );
        let model = model_name(language);
        let model_bytes = fs::read(tessdata.join(format!("{model}.traineddata")))?;
        let identity = OcrModelIdentity {
            engine: ENGINE.to_owned(),
            engine_version: VERSION.to_owned(),
            model: model.to_owned(),
            model_sha256: format!("{:x}", Sha256::digest(model_bytes)),
        };
        Ok(Self {
            executable,
            tessdata,
            identity,
        })
    }

    pub fn identity(&self) -> &OcrModelIdentity {
        &self.identity
    }

    pub(super) fn recognise_raster(
        &self,
        pixels: &[u8],
        width: u32,
        height: u32,
        dpi: u32,
        cancel: &AtomicBool,
    ) -> anyhow::Result<OcrRecognition> {
        self.recognise(pixels, width, height, dpi, ThresholdMethod::Sauvola, cancel)
    }

    /// Recognise one grayscale page, with both text and word confidence from
    /// the same recognition. PGM bytes are passed as standard input; neither
    /// an image codec nor a network connection is needed by the executable.
    fn recognise(
        &self,
        pixels: &[u8],
        width: u32,
        height: u32,
        dpi: u32,
        method: ThresholdMethod,
        cancel: &AtomicBool,
    ) -> anyhow::Result<OcrRecognition> {
        ensure_not_cancelled(cancel)?;
        let temporary = tempfile::tempdir()?;
        let dir = temporary.path();
        let input_name = dir.join("page.pgm");
        let mut input = File::create(&input_name)?;
        write_pgm(&mut input, pixels, width, height)?;
        drop(input);
        ensure_not_cancelled(cancel)?;

        let output = dir.join("result");
        let diagnostics = dir.join("stderr.txt");
        let mut command = Command::new(&self.executable);
        command
            .arg("stdin")
            .arg(tesseract_cli_path(&output))
            .arg("--tessdata-dir")
            .arg(tesseract_cli_path(&self.tessdata))
            .args(["-l", &self.identity.model, "--oem", "1", "--psm", "3"])
            .args(["--dpi", &dpi.to_string(), "-c", method.argument()])
            .args(["-c", "tessedit_create_txt=1", "-c", "tessedit_create_tsv=1"])
            .current_dir(dir)
            .stdin(Stdio::from(File::open(input_name)?))
            .stdout(Stdio::null())
            .stderr(Stdio::from(File::create(&diagnostics)?))
            .env("OMP_THREAD_LIMIT", "1");
        for name in [
            "TESSDATA_PREFIX",
            "LD_LIBRARY_PATH",
            "LD_PRELOAD",
            "DYLD_LIBRARY_PATH",
            "DYLD_FALLBACK_LIBRARY_PATH",
            "DYLD_INSERT_LIBRARIES",
        ] {
            command.env_remove(name);
        }
        hide_console(&mut command);
        let mut child = ChildGuard(command.spawn()?);
        let started = Instant::now();
        loop {
            ensure_not_cancelled(cancel)?;
            if let Some(status) = child.0.try_wait()? {
                anyhow::ensure!(
                    status.success(),
                    "Tesseract failed: {}",
                    fs::read_to_string(&diagnostics).unwrap_or_default().trim()
                );
                break;
            }
            anyhow::ensure!(started.elapsed() < PAGE_TIMEOUT, "Tesseract page timed out");
            std::thread::sleep(POLL_INTERVAL);
        }
        ensure_not_cancelled(cancel)?;

        let text = fs::read_to_string(output.with_extension("txt"))?.replace("\r\n", "\n");
        let (words, positions) = parse_tsv(&fs::read_to_string(output.with_extension("tsv"))?)?;
        Ok(OcrRecognition {
            text,
            identity: self.identity.clone(),
            words,
            positions,
        })
    }
}

/// Keep canonical paths for Rust's file checks, but pass the compatible
/// spelling to Tesseract's file APIs. On Windows its model loader appends
/// a slash to the directory, which fails for ordinary verbatim drive paths.
fn tesseract_cli_path(path: &Path) -> &Path {
    #[cfg(windows)]
    {
        dunce::simplified(path)
    }
    #[cfg(not(windows))]
    {
        path
    }
}

fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// Own the child even if the caller cancels, errors or unwinds.
struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

fn ensure_not_cancelled(cancel: &AtomicBool) -> anyhow::Result<()> {
    anyhow::ensure!(!cancel.load(Ordering::Relaxed), "OCR cancelled");
    Ok(())
}

fn write_pgm(writer: &mut impl Write, pixels: &[u8], width: u32, height: u32) -> io::Result<()> {
    let count = (width as usize).checked_mul(height as usize);
    if width == 0
        || height == 0
        || width as usize > MAX_DIMENSION
        || height as usize > MAX_DIMENSION
        || count != Some(pixels.len())
        || pixels.len() > MAX_PIXELS
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid OCR raster dimensions",
        ));
    }
    write!(writer, "P5\n{width} {height}\n255\n")?;
    writer.write_all(pixels)
}

fn parse_tsv(tsv: &str) -> anyhow::Result<(Vec<OcrWordConfidence>, Vec<OcrWordPosition>)> {
    let mut lines = tsv.lines();
    anyhow::ensure!(
        lines.next()
            == Some(
                "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext"
            ),
        "Unexpected Tesseract TSV header"
    );
    let mut words = Vec::new();
    let mut positions = Vec::new();
    for line in lines {
        let fields = line.splitn(12, '\t').collect::<Vec<_>>();
        anyhow::ensure!(fields.len() == 12, "Malformed Tesseract TSV row");
        if fields[0] != "5" || fields[11].trim().is_empty() {
            continue;
        }
        let confidence: f64 = fields[10].parse()?;
        anyhow::ensure!(
            confidence.is_finite() && (0.0..=100.0).contains(&confidence),
            "Invalid Tesseract word confidence"
        );
        positions.push(OcrWordPosition {
            left: fields[6].parse()?,
            top: fields[7].parse()?,
            width: fields[8].parse()?,
            height: fields[9].parse()?,
        });
        words.push(OcrWordConfidence {
            text: fields[11].to_owned(),
            block: fields[2].parse()?,
            paragraph: fields[3].parse()?,
            line: fields[4].parse()?,
            word: fields[5].parse()?,
            confidence_millionths: (confidence * 1_000_000.0).round() as u32,
        });
    }
    Ok((words, positions))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_selects_only_its_model() {
        assert_eq!(model_name(ProjectLanguage::En), "eng");
        assert_eq!(model_name(ProjectLanguage::Pt), "por");
        assert_eq!(model_name(ProjectLanguage::Fr), "fra");
    }

    #[test]
    fn dpi_uses_the_actual_render_height_instead_of_the_requested_preset() {
        assert_eq!(raster_dpi(1233, 444.0), 200);
        assert_eq!(raster_dpi(3200, 1200.0), 192);
        assert_eq!(raster_dpi(1, 1000.0), 1);
    }

    #[test]
    fn grey_paper_with_a_white_border_needs_local_thresholding() {
        let Some(binary) = std::env::var_os("CORPUSWRIGHT_OCR_TEST_BINARY") else {
            assert!(std::env::var_os("CI").is_none(), "CI must stage OCR");
            return;
        };
        let resources =
            PathBuf::from(std::env::var_os("CORPUSWRIGHT_OCR_DIR").expect("staged OCR resources"));
        ocr::set_ocr_resource_dir(resources.clone()).unwrap();
        let engine = Tesseract::new(
            &PathBuf::from(binary),
            &resources.join("tessdata"),
            ProjectLanguage::Pt,
        )
        .unwrap();
        let pdf = corpuswright_test_support::accent_ocr_pdf_bytes("pt-grey").unwrap();
        let cancel = AtomicBool::new(false);
        let global = engine
            .recognise_pdf_page_with_method(
                &pdf,
                0,
                PdfOcrQuality::Balanced,
                &cancel,
                ThresholdMethod::GlobalOtsu,
            )
            .unwrap();
        assert!(global.recognition.words.is_empty());
        assert!(global.recognition.text.trim().is_empty());
        let selected = engine
            .recognise_pdf_page(&pdf, 0, PdfOcrQuality::Balanced, &cancel)
            .unwrap();
        assert_eq!(
            selected
                .recognition
                .text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
            "A ação não é fácil. O português tem acentuação. A manhã começou com emoção. O coração está tranquilo. A árvore cresceu à margem do rio. A avó trouxe açúcar e café."
        );
        assert_eq!(selected.recognition.words.len(), 31);
    }

    #[cfg(windows)]
    #[test]
    fn windows_cli_path_removes_verbatim_prefix_from_regular_drive_paths() {
        let model_dir = Path::new(r"\\?\D:\installed application\ocr\tessdata");
        let output = Path::new(r"\\?\D:\temporary output\result");
        assert_eq!(
            tesseract_cli_path(model_dir),
            Path::new(r"D:\installed application\ocr\tessdata")
        );
        assert_eq!(
            tesseract_cli_path(output),
            Path::new(r"D:\temporary output\result")
        );
        // Reserved names must not be naively stripped into a path with a
        // different meaning. The path normaliser leaves those untouched.
        let reserved = Path::new(r"\\?\D:\COM1");
        assert_eq!(tesseract_cli_path(reserved), reserved);
    }

    #[test]
    fn raw_pixels_have_exact_pgm_header() {
        let mut result = Vec::new();
        write_pgm(&mut result, &[0, 127, 255, 128], 2, 2).unwrap();
        assert_eq!(result, b"P5\n2 2\n255\n\x00\x7f\xff\x80");
        assert!(write_pgm(&mut result, &[0], 2, 2).is_err());
        assert!(write_pgm(&mut result, &[], 0, 0).is_err());
    }

    #[test]
    fn accepts_shared_renderer_rounding_but_rejects_larger_rasters() {
        let rounded = vec![255; 3742 * 3742];
        assert!(write_pgm(&mut io::sink(), &rounded, 3742, 3742).is_ok());
        let oversized = vec![255; 3744 * 3744];
        assert!(write_pgm(&mut io::sink(), &oversized, 3744, 3744).is_err());
        assert!(write_pgm(&mut io::sink(), &[0; 4097], 4097, 1).is_err());
    }

    #[test]
    fn captures_accented_words_and_original_confidence() {
        let tsv = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\r\n1\t1\t0\t0\t0\t0\t0\t0\t100\t50\t-1\t\r\n5\t1\t1\t1\t1\t1\t0\t0\t100\t50\t98.123456\tportuguês\r\n5\t1\t1\t1\t1\t2\t10\t0\t90\t50\t87.000000\tfrançais\r\n";
        let (words, positions) = parse_tsv(tsv).unwrap();
        assert_eq!(positions[1].left, 10);
        assert_eq!(positions[0].width, 100);
        assert_eq!(words.len(), 2);
        assert_eq!(words[0].text, "português");
        assert_eq!(words[0].confidence_millionths, 98_123_456);
        assert_eq!(words[1].text, "français");
        let mut word = words[1].clone();
        word.confidence_millionths = 80_000_000;
        assert!(!word.is_uncertain());
        word.confidence_millionths -= 1;
        assert!(word.is_uncertain());
        assert!(parse_tsv(&tsv.replace("98.123456", "NaN")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn running_process_is_cancelled_and_reaped() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        let temporary = tempfile::tempdir().unwrap();
        let binary = temporary.path().join("ocr-tesseract");
        fs::write(&binary, b"#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'tesseract 5.5.6'; exit 0; fi\nexec sleep 30\n").unwrap();
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(temporary.path().join("por.traineddata"), b"fixture model").unwrap();
        let engine = Tesseract::new(&binary, temporary.path(), ProjectLanguage::Pt).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&cancel);
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            flag.store(true, Ordering::Relaxed);
        });
        let started = Instant::now();
        let result = engine.recognise(&[0; 4], 2, 2, 200, ThresholdMethod::Sauvola, &cancel);
        thread.join().unwrap();
        assert!(result.unwrap_err().to_string().contains("cancelled"));
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn cancelled_page_never_starts_a_process() {
        let cancel = AtomicBool::new(true);
        assert!(ensure_not_cancelled(&cancel).is_err());
    }
}
