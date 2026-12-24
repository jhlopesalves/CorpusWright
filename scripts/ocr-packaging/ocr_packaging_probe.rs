// Temporary static-link packaging probe; not the application's OCR implementation.
use std::ffi::{CStr, CString, OsStr, c_char, c_int, c_void};
use std::fs;
use std::path::Path;
use std::ptr::{self, NonNull};

const OEM_LSTM_ONLY: c_int = 1;
const PSM_AUTO: c_int = 3;

unsafe extern "C" {
    fn TessBaseAPICreate() -> *mut c_void;
    fn TessBaseAPIDelete(handle: *mut c_void);
    fn TessBaseAPIInit5(
        handle: *mut c_void,
        data: *const c_char,
        data_size: c_int,
        language: *const c_char,
        mode: c_int,
        configs: *mut *mut c_char,
        configs_size: c_int,
        vars_vec: *mut *mut c_char,
        vars_values: *mut *mut c_char,
        vars_vec_size: usize,
        set_only_non_debug_params: c_int,
    ) -> c_int;
    fn TessBaseAPISetPageSegMode(handle: *mut c_void, mode: c_int);
    fn TessBaseAPISetImage2(handle: *mut c_void, pix: *mut c_void);
    fn TessBaseAPIRecognize(handle: *mut c_void, monitor: *mut c_void) -> c_int;
    fn TessBaseAPIGetUTF8Text(handle: *mut c_void) -> *mut c_char;
    fn TessDeleteText(text: *const c_char);
    fn pixReadMem(data: *const u8, size: usize) -> *mut c_void;
    fn pixDestroy(pix: *mut *mut c_void);
}

struct Image(NonNull<c_void>);
impl Drop for Image {
    fn drop(&mut self) {
        let mut image = self.0.as_ptr();
        // SAFETY: this pointer is owned by the guard and was allocated by pixReadMem.
        unsafe { pixDestroy(&mut image) };
    }
}

struct Api(NonNull<c_void>);
impl Drop for Api {
    fn drop(&mut self) {
        // SAFETY: the guard receives ownership from TessBaseAPICreate.
        unsafe { TessBaseAPIDelete(self.0.as_ptr()) };
    }
}

struct Text(NonNull<c_char>);
impl Drop for Text {
    fn drop(&mut self) {
        // SAFETY: Tesseract owns the returned allocation until TessDeleteText.
        unsafe { TessDeleteText(self.0.as_ptr()) };
    }
}

fn recognise(tessdata: &Path, language: &str, input: &Path, output: &Path) -> Result<(), String> {
    if !matches!(language, "eng" | "por" | "fra") {
        return Err("Expected one of eng, por or fra".to_owned());
    }

    // Read through Rust's OS-native paths, including Windows paths with accents;
    // the C APIs receive image and model bytes rather than narrow path strings.
    let model = fs::read(tessdata.join(format!("{language}.traineddata")))
        .map_err(|error| format!("Could not read the model: {error}"))?;
    let model_size = c_int::try_from(model.len()).map_err(|error| error.to_string())?;
    if model_size == 0 {
        return Err("Recognition model is empty".to_owned());
    }
    let bytes = fs::read(input).map_err(|error| format!("Could not read the image: {error}"))?;
    let code = CString::new(language).map_err(|error| error.to_string())?;

    // SAFETY: the input and model byte buffers remain live until the API guard
    // is dropped. The returned image, API and text are separately owned and
    // disposed in reverse order. All optional pointer arrays are absent/length 0.
    unsafe {
        let pix = Image(
            NonNull::new(pixReadMem(bytes.as_ptr(), bytes.len()))
                .ok_or("Could not decode the image")?,
        );
        let api = Api(NonNull::new(TessBaseAPICreate()).ok_or("Could not create Tesseract")?);
        let address = api.0.as_ptr();
        if TessBaseAPIInit5(
            address,
            model.as_ptr().cast(),
            model_size,
            code.as_ptr(),
            OEM_LSTM_ONLY,
            ptr::null_mut(),
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            0,
            0,
        ) != 0
        {
            return Err("Tesseract could not initialise the language model".to_owned());
        }
        TessBaseAPISetPageSegMode(address, PSM_AUTO);
        TessBaseAPISetImage2(address, pix.0.as_ptr());
        if TessBaseAPIRecognize(address, ptr::null_mut()) != 0 {
            return Err("Tesseract could not recognise the page".to_owned());
        }
        let text = Text(
            NonNull::new(TessBaseAPIGetUTF8Text(address)).ok_or("Tesseract returned no text")?,
        );
        let utf8 = CStr::from_ptr(text.0.as_ptr())
            .to_str()
            .map_err(|error| format!("Tesseract returned invalid UTF-8: {error}"))?;
        fs::write(output, utf8.as_bytes())
            .map_err(|error| format!("Could not write OCR text: {error}"))?;
    }
    Ok(())
}

/// The experiment runs before Tauri starts and only for the exact probe flag.
/// Success is communicated by an explicit UTF-8 file and exit status; no
/// console is needed when the Windows release binary has GUI subsystem.
pub fn maybe_run() -> bool {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.first().map(|arg| arg.as_os_str()) != Some(OsStr::new("--ocr-accents-probe")) {
        return false;
    }
    if args.len() != 5 {
        eprintln!("Usage: --ocr-accents-probe <tessdata-dir> <language> <image> <output-path>");
        std::process::exit(2);
    }
    let result = args[2]
        .to_str()
        .ok_or("Language code is not UTF-8".to_owned())
        .and_then(|language| {
            recognise(
                Path::new(&args[1]),
                language,
                Path::new(&args[3]),
                Path::new(&args[4]),
            )
        });
    if let Err(error) = result {
        // The Windows GUI binary may not have a stderr console; retain the
        // diagnostic beside the requested output, without masquerading as OCR.
        let mut diagnostic = args[4].clone();
        diagnostic.push(".error.txt");
        let _ = fs::write(diagnostic, &error);
        eprintln!("{error}");
        std::process::exit(1);
    }
    true
}
