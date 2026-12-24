use corpuswright_web::Workspace;
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, Read};

#[derive(Deserialize)]
struct Fixture {
    language: String,
    texts: Vec<(String, String)>,
    commands: Vec<(String, Value)>,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input)?;
    let fixture: Fixture = serde_json::from_str(&input)?;
    let mut engine = Workspace::new(&fixture.language)?;
    for (path, text) in fixture.texts {
        engine.add_text(&path, text)?;
    }
    let results: Vec<_> = fixture
        .commands
        .into_iter()
        .map(
            |(name, args)| match engine.command(&name, &args, "2026-12-24T00:00:00Z") {
                Ok(result) => json!({"ok": result}),
                Err(error) => json!({"error": error}),
            },
        )
        .collect();
    println!("{}", serde_json::to_string(&results)?);
    Ok(())
}
