// Packaging experiment only. This module is inserted into a temporary build;
// the normal application OCR path remains unchanged.
use std::{
    env, fs, io,
    path::PathBuf,
    process::{Command, Stdio},
};

pub fn maybe_run() -> bool {
    let mut args = env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--ocr-accents-probe")) {
        return false;
    }
    let rest = args.collect::<Vec<_>>();
    if rest.len() != 4 {
        std::process::exit(2);
    }
    let data = PathBuf::from(&rest[0]);
    let lang = &rest[1];
    let image = PathBuf::from(&rest[2]);
    let output = PathBuf::from(&rest[3]);
    let result = (|| -> io::Result<()> {
        let exe = env::current_exe()?;
        let name = if cfg!(windows) {
            "ocr-tesseract.exe"
        } else {
            "ocr-tesseract"
        };
        let binary = exe
            .parent()
            .ok_or_else(|| io::Error::other("Missing application directory"))?
            .join(name);
        let stream = fs::File::create(&output)?;
        let mut child = Command::new(binary);
        child
            .arg("stdin")
            .arg("stdout")
            .arg("--tessdata-dir")
            .arg(data)
            .arg("-l")
            .arg(lang)
            .args(["--oem", "1", "--psm", "3"])
            .env("OMP_THREAD_LIMIT", "1")
            .stdin(Stdio::from(fs::File::open(image)?))
            .stdout(Stdio::from(stream))
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            child.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let result = child.output()?;
        if !result.status.success() {
            return Err(io::Error::other(
                String::from_utf8_lossy(&result.stderr).into_owned(),
            ));
        }
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::write(output.with_extension("error.txt"), error.to_string());
        std::process::exit(1);
    }
    true
}
