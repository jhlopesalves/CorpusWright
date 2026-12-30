//! Write a serialised result using the native core, for comparison with the browser writer.
use corpuswright_core::result_export::{ResultFile, write_result};
use std::io::Read;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let format = args.next().ok_or("Missing format")?;
    let path = args.next().ok_or("Missing output path")?;
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input)?;
    let file: ResultFile = serde_json::from_str(&input)?;
    std::fs::write(path, write_result(&file, &format)?)?;
    Ok(())
}
