//! Files of analysis results, separate from the export of prepared texts.
use serde::{Deserialize, Serialize};
mod archive;
pub use archive::csv_archive;
mod csv;
mod excel;
mod word;
mod xml;
pub use csv::csv;
pub use excel::{EXCEL_ROWS, xlsx};
pub use word::docx;

/// A cell preserves the type of the answer, including an absent estimate.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(untagged)]
pub enum Cell {
    Number(serde_json::Number),
    Text(String),
    Boolean(bool),
    Empty,
}

impl Cell {
    pub fn text(&self) -> String {
        match self {
            Self::Number(n) => n.to_string(),
            Self::Text(s) => s.clone(),
            Self::Boolean(b) => if *b { "TRUE" } else { "FALSE" }.into(),
            Self::Empty => String::new(),
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultFile {
    pub name: String,
    pub caption: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Cell>>,
    /// Ordered fields, with missing information omitted by the caller.
    pub record: Vec<(String, String)>,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub speaker_labels: bool,
    #[serde(default)]
    pub concordance: bool,
    #[serde(default)]
    pub blank_node: bool,
}

impl ResultFile {
    pub fn validate(&self) -> Result<(), String> {
        if self.name.is_empty()
            || self.name == "."
            || self.name == ".."
            || self.name.contains(['/', '\\', ':'])
            || self.name.chars().any(char::is_control)
        {
            return Err("Invalid result file name.".into());
        }
        if self.columns.is_empty() || self.rows.iter().any(|r| r.len() != self.columns.len()) {
            return Err("Result rows do not match their columns.".into());
        }
        if self.concordance && self.columns.len() < 4 {
            return Err("Concordance lines require four columns.".into());
        }
        Ok(())
    }

    pub fn record_text(&self) -> String {
        let mut text = String::new();
        for (key, value) in &self.record {
            text.push_str(key);
            text.push_str(": ");
            text.push_str(value);
            text.push('\n');
        }
        text
    }
}

/// Document, workbook or CSV archive. The same writer is used on every platform.
pub fn write_result(file: &ResultFile, format: &str) -> Result<Vec<u8>, String> {
    match format {
        "docx" => docx(file),
        "xlsx" => xlsx(file),
        "csv" => csv(file),
        "zip" => csv_archive(file),
        "record" => {
            file.validate()?;
            Ok(file.record_text().into_bytes())
        }
        _ => Err("Unknown result file format.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn absent_and_typed_cells_are_distinct() {
        let cells: Vec<Cell> = serde_json::from_str(r#"[null,0,"0","=a",true,"ação"]"#).unwrap();
        assert_eq!(cells[0], Cell::Empty);
        assert_ne!(cells[0], cells[1]);
        assert_ne!(cells[1], cells[2]);
        assert_eq!(cells[3].text(), "=a");
        assert_eq!(cells[4].text(), "TRUE");
        assert_eq!(cells[5].text(), "ação");
    }

    #[test]
    fn decimal_values_round_trip_without_losing_a_bit() {
        let original = "1.2425713424339853e-5";
        let cell: Cell = serde_json::from_str(original).unwrap();
        assert_eq!(
            original.parse::<f64>().unwrap().to_bits(),
            cell.text().parse::<f64>().unwrap().to_bits()
        );
    }

    #[test]
    fn names_cannot_select_another_directory() {
        let mut file: ResultFile = serde_json::from_str(
            r#"{"name":"../bad","caption":"","columns":["Word"],"rows":[["a"]],"record":[]}"#,
        )
        .unwrap();
        assert!(file.validate().is_err());
        file.name = "british-english-words".into();
        assert!(file.validate().is_ok());
        file.rows.push(vec![]);
        assert!(file.validate().is_err());
    }
}
