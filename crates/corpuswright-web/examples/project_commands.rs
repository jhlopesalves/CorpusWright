//! The commands of the application on the files of the computer, one for each line of the input.

use corpuswright_core::CleaningConfig;
use corpuswright_web::app::AppWorkspace;
use serde_json::{Value, json};
use std::io::BufRead;
use std::path::Path;

fn answer(workspace: &mut AppWorkspace, line: &str) -> Result<Value, String> {
    let request: Value = serde_json::from_str(line).map_err(|error| error.to_string())?;
    let args = &request["args"];
    match request["command"].as_str().unwrap_or_default() {
        "read_document_text" => {
            let config: CleaningConfig = serde_json::from_value(args["cleaningConfig"].clone())
                .map_err(|error| error.to_string())?;
            let path = args["path"].as_str().unwrap_or_default();
            workspace
                .read_document_text(Path::new(path), &config, true)
                .map(Value::String)
        }
        command => workspace.command(command, args, "2026-12-27T00:00:00Z"),
    }
}

fn main() {
    let mut workspace = AppWorkspace::new();
    for line in std::io::stdin().lock().lines() {
        let answer = match answer(&mut workspace, &line.unwrap()) {
            Ok(answer) => json!({ "answer": answer }),
            Err(error) => json!({ "error": error }),
        };
        println!("{answer}");
    }
}
