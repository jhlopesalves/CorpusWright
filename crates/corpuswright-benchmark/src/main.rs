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

/// Benchmark-only streaming input, ordered exactly as an analysis build.
struct StreamingBenchmark {
    builder: Option<corpuswright_core::analysis::keyness::BenchmarkVocabularyBuilder>,
    vocabulary: Option<corpuswright_core::analysis::keyness::BenchmarkVocabulary>,
    config: corpuswright_core::CleaningConfig,
    language: String,
    last_path: Option<std::path::PathBuf>,
    texts: usize,
    tokens: u64,
}

impl StreamingBenchmark {
    fn new(input: &Value) -> Result<Self, String> {
        let config =
            serde_json::from_value(input["cleaningConfig"].clone()).map_err(|e| e.to_string())?;
        Ok(Self {
            builder: Some(
                corpuswright_core::analysis::keyness::BenchmarkVocabularyBuilder::new(
                    corpuswright_core::analysis::FrequencyTokenClass::Alphabetic,
                ),
            ),
            vocabulary: None,
            config,
            language: string(input, "language")?.to_owned(),
            last_path: None,
            texts: 0,
            tokens: 0,
        })
    }
    fn handle(&mut self, input: &Value) -> Result<Value, String> {
        match string(input, "op")? {
            "stream_text" => {
                let path = string(input, "path")?;
                let next = std::path::PathBuf::from(path);
                if self.last_path.as_ref().is_some_and(|last| last >= &next) {
                    return Err("Benchmark text paths must be unique and in analysis order.".into());
                }
                let text = Workspace::benchmark_processed_text(
                    &self.language,
                    path,
                    string(input, "text")?.to_owned(),
                    &self.config,
                )?;
                let n = self
                    .builder
                    .as_mut()
                    .ok_or("Streaming input is closed.")?
                    .push(&text, &TokenizationConfig::default());
                self.last_path = Some(next);
                self.texts += 1;
                self.tokens += n;
                Ok(json!(n))
            }
            "stream_finish" => {
                self.vocabulary = Some(
                    self.builder
                        .take()
                        .ok_or("Streaming input is closed.")?
                        .finish(),
                );
                Ok(json!({"texts": self.texts, "tokens": self.tokens}))
            }
            "stream_measure" => {
                let query: corpuswright_core::analysis::keyness::KeynessQuery =
                    serde_json::from_value(input["query"].clone()).map_err(|e| e.to_string())?;
                let vocabulary = self
                    .vocabulary
                    .as_ref()
                    .ok_or("Complete streaming input first.")?;
                if vocabulary.token_class() != query.token_class {
                    return Err("Benchmark token class differs.".into());
                }
                vocabulary.measure(
                    &query,
                    input["plantSeed"].as_u64().ok_or("Missing plant seed.")?,
                    input["ratio"].as_f64().ok_or("Missing planting ratio.")?,
                )
            }
            _ => Err("Unknown streaming benchmark operation.".into()),
        }
    }
}

fn main() -> io::Result<()> {
    let mut workspace = Workspace::new("en").expect("supported language");
    let mut streaming: Option<StreamingBenchmark> = None;
    #[cfg(feature = "native")]
    let mut native = native::Native::new();
    let mut out = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines() {
        let response = serde_json::from_str::<Value>(&line?)
            .map_err(|err| err.to_string())
            .and_then(|input| {
                match input["op"].as_str() {
                    Some("stream_begin") => {
                        streaming = Some(StreamingBenchmark::new(&input)?);
                        return Ok(Value::Null);
                    }
                    Some("stream_text" | "stream_finish" | "stream_measure") => {
                        return streaming
                            .as_mut()
                            .ok_or("Start streaming input first.")?
                            .handle(&input);
                    }
                    _ => {}
                }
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
