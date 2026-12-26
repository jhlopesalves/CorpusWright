//! Command-line measurement of PDF recognition, excluding extraction and OCR.

#[cfg(feature = "native-extraction")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use corpuswright_core::CancellationToken;
    use corpuswright_core::sources::pdf::recognition::recognise_pdf;
    use std::path::PathBuf;
    use std::time::Instant;

    let cancel = CancellationToken::new();
    for path in std::env::args_os().skip(1).map(PathBuf::from) {
        let start = Instant::now();
        let result = recognise_pdf(&path, None, &cancel, |_, _| {})?;
        println!(
            "{}",
            serde_json::json!({
                "file": path.file_stem().unwrap_or_default().to_string_lossy(),
                "seconds": start.elapsed().as_secs_f64(),
                "result": result,
            })
        );
    }
    Ok(())
}

#[cfg(not(feature = "native-extraction"))]
fn main() {
    eprintln!("PDF recognition requires native extraction.");
}
