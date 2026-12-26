//! Isolate a trial page in a child of the application. PDFium rendering is
//! synchronous and cannot be interrupted; a deadline can terminate this child
//! without retaining the renderer lock in the main application.

use corpuswright_core::sources::pdf::{
    ocr,
    trial::{TrialRendered, render_trial_page},
};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

const RESPONSE_LIMIT: usize = 24 * 1024 * 1024;
const TRIAL_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct TrialRequest {
    pub(crate) path: PathBuf,
    pub(crate) page_index: usize,
    pub(crate) width: u32,
    pub(crate) need_ocr: bool,
    pub(crate) resource_dir: Option<PathBuf>,
}

/// Entrypoint before Tauri initialisation, with a length-prefixed in-memory response.
pub(crate) fn child_main() -> Result<(), String> {
    let request: TrialRequest =
        serde_json::from_reader(std::io::stdin().lock()).map_err(|e| e.to_string())?;
    if let Some(dir) = request.resource_dir {
        ocr::set_ocr_resource_dir(dir).map_err(|e| e.to_string())?
    }
    let bytes = std::fs::read(&request.path).map_err(|e| e.to_string())?;
    let result = render_trial_page(&bytes, request.page_index, request.width, request.need_ocr)
        .map_err(|e| e.to_string())?;
    let metadata = serde_json::to_vec(&result.metadata).map_err(|e| e.to_string())?;
    if metadata.len() + result.png.len() + result.pixels.len() + 16 > RESPONSE_LIMIT {
        return Err("Trial page exceeds memory limit.".to_owned());
    }
    let mut output = std::io::stdout().lock();
    output
        .write_all(&(metadata.len() as u64).to_le_bytes())
        .map_err(|e| e.to_string())?;
    output
        .write_all(&(result.png.len() as u64).to_le_bytes())
        .map_err(|e| e.to_string())?;
    output.write_all(&metadata).map_err(|e| e.to_string())?;
    output.write_all(&result.png).map_err(|e| e.to_string())?;
    output
        .write_all(&result.pixels)
        .map_err(|e| e.to_string())?;
    Ok(())
}

struct ChildGuard(Child);
impl Drop for ChildGuard {
    fn drop(&mut self) {
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

pub(crate) fn run_page(
    request: &TrialRequest,
    cancel: &AtomicBool,
) -> Result<TrialRendered, String> {
    if cancel.load(Ordering::Relaxed) {
        return Err("Trial cancelled.".to_owned());
    }
    let mut command = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
    command
        .arg("--prepare-trial-page")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = ChildGuard(command.spawn().map_err(|e| e.to_string())?);
    let mut writer = child
        .0
        .stdin
        .take()
        .ok_or_else(|| "Trial input pipe unavailable.".to_owned())?;
    serde_json::to_writer(&mut writer, request).map_err(|e| e.to_string())?;
    drop(writer);
    let stdout = child
        .0
        .stdout
        .take()
        .ok_or_else(|| "Trial output pipe unavailable.".to_owned())?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout
            .take((RESPONSE_LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let start = Instant::now();
    let status = loop {
        if cancel.load(Ordering::Relaxed) || start.elapsed() >= TRIAL_TIMEOUT {
            let _ = child.0.kill();
            let _ = child.0.wait();
            let _ = reader.join();
            return Err(if cancel.load(Ordering::Relaxed) {
                "Trial cancelled."
            } else {
                "Page trial timed out."
            }
            .to_owned());
        }
        if let Some(status) = child.0.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let bytes = reader
        .join()
        .map_err(|_| "Trial response unavailable.".to_owned())?
        .map_err(|e| e.to_string())?;
    if !status.success() || bytes.len() < 16 || bytes.len() > RESPONSE_LIMIT {
        return Err("Page trial failed.".to_owned());
    }
    let length = u64::from_le_bytes(bytes[..8].try_into().unwrap()) as usize;
    let image_length = u64::from_le_bytes(bytes[8..16].try_into().unwrap()) as usize;
    let end = 16usize
        .checked_add(length)
        .filter(|&v| v <= bytes.len())
        .ok_or_else(|| "Invalid trial response.".to_owned())?;
    let image_end = end
        .checked_add(image_length)
        .filter(|&v| v <= bytes.len())
        .ok_or_else(|| "Invalid trial response.".to_owned())?;
    let metadata = serde_json::from_slice(&bytes[16..end]).map_err(|e| e.to_string())?;
    Ok(TrialRendered {
        metadata,
        png: bytes[end..image_end].to_vec(),
        pixels: bytes[image_end..].to_vec(),
    })
}
