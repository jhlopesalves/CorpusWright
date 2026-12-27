//! JSON-lines driver of the public core and browser command APIs.
//! The statistical reference is a separate Python program, not linked here.
use corpuswright_core::text::tokenisation::{TokenizationConfig, tokenize};
use corpuswright_web::Workspace;
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
#[cfg(feature = "native")]
mod native;

fn string<'a>(request: &'a Value, name: &str) -> Result<&'a str, String> {
    request[name]
        .as_str()
        .ok_or_else(|| format!("Missing string: {name}"))
}

fn handle(workspace: &mut Workspace, input: &Value) -> Result<Value, String> {
    match string(input, "op")? {
        "reset" => {
            *workspace = Workspace::new(string(input, "language")?)?;
            Ok(Value::Null)
        }
        "text" => {
            workspace.add_text(string(input, "path")?, string(input, "text")?.to_owned())?;
            Ok(Value::Null)
        }
        "package" => {
            let bytes = std::fs::read(string(input, "path")?).map_err(|e| e.to_string())?;
            workspace.load_package(&bytes, string(input, "sha256")?)
        }
        "annotation" => {
            let bytes = std::fs::read(string(input, "path")?).map_err(|e| e.to_string())?;
            workspace.attach_annotation(&bytes)
        }
        "tokenize" => {
            let cfg = TokenizationConfig::default();
            let tokens = tokenize(string(input, "text")?, 0, &cfg);
            Ok(json!(
                tokens
                    .iter()
                    .filter(|token| token.counts_as_word())
                    .map(|token| {
                        json!({"surface":token.surface, "key":token.aggregation_key(&cfg),
                       "start":token.byte_start,"end":token.byte_end})
                    })
                    .collect::<Vec<_>>()
            ))
        }
        "keyness_matrix" => {
            let lengths: Vec<u64> =
                serde_json::from_value(input["lengths"].clone()).map_err(|e| e.to_string())?;
            let side: Vec<bool> =
                serde_json::from_value(input["side"].clone()).map_err(|e| e.to_string())?;
            let counts: Vec<Vec<u64>> =
                serde_json::from_value(input["counts"].clone()).map_err(|e| e.to_string())?;
            corpuswright_core::analysis::keyness::benchmark_matrix(
                &lengths,
                &side,
                &counts,
                input["diagnostics"].as_bool().unwrap_or(false),
            )
        }
        "command" => workspace.command(
            string(input, "name")?,
            &input["args"],
            "1970-01-01T00:00:00Z",
        ),
        operation => Err(format!("Unknown operation: {operation}")),
    }
}

fn main() -> io::Result<()> {
    let mut workspace = Workspace::new("en").expect("supported language");
    #[cfg(feature = "native")]
    let mut native = native::Native::new();
    let mut out = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines() {
        let response = serde_json::from_str::<Value>(&line?)
            .map_err(|err| err.to_string())
            .and_then(|input| {
                #[cfg(feature = "native")]
                if matches!(
                    input["op"].as_str(),
                    Some(
                        "tag"
                            | "tag_readings"
                            | "ocr"
                            | "extract"
                            | "extract_processed"
                            | "artifacts"
                            | "clean"
                    )
                ) {
                    return native.handle(&input);
                }
                handle(&mut workspace, &input)
            });
        let result = match response {
            Ok(value) => json!({"value":value}),
            Err(error) => json!({"error":error}),
        };
        writeln!(out, "{result}")?;
        out.flush()?;
    }
    Ok(())
}
