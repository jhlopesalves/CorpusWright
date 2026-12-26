use super::*;
use crate::text::tokenisation::{TokenKind, TokenizationConfig, tokenize};

fn label(form: SpeakerLabelForm, name: &str) -> SpeakerLabel {
    SpeakerLabel {
        form,
        name: name.to_string(),
    }
}

fn counted_words(text: &str) -> Vec<&str> {
    tokenize(text, 0, &TokenizationConfig::default())
        .into_iter()
        .filter(|token| token.counts_as_word())
        .map(|token| token.surface)
        .collect()
}

fn names(found: &[CountedSpeakerLabel]) -> Vec<(&str, usize)> {
    found
        .iter()
        .map(|label| (label.label.name.as_str(), label.count))
        .collect()
}

#[test]
fn only_the_label_at_the_beginning_leaves_the_counts() {
    let text = "Paul: Yes, Paul was there.";
    let (marked, labels) = mark_labels(text, &[label(SpeakerLabelForm::Colon, "Paul")]);
    assert_eq!(labels, 1);
    assert_eq!(without_marks(&marked), text);
    assert_eq!(counted_words(&marked), ["Yes", "Paul", "was", "there"]);
    let tokens = tokenize(&marked, 0, &TokenizationConfig::default());
    assert_eq!(tokens[0].surface, "Paul");
    assert_eq!(tokens[0].kind, TokenKind::SpeakerLabel);
    assert_eq!(tokens[1].kind, TokenKind::SpeakerLabel);
}

#[test]
fn a_time_beside_a_label_is_part_of_it() {
    for (text, form, name) in [
        ("S1 00:01:12 Good morning.", SpeakerLabelForm::Number, "S1"),
        (
            "[Speaker 1] 00:01 Good morning.",
            SpeakerLabelForm::Bracket,
            "Speaker 1",
        ),
        (
            "Paul 00:01:12 Good morning.",
            SpeakerLabelForm::Time,
            "Paul",
        ),
        (
            "00:01:12 Paul: Good morning.",
            SpeakerLabelForm::Colon,
            "Paul",
        ),
        (
            "Paul: [00:01:12] Good morning.",
            SpeakerLabelForm::Colon,
            "Paul",
        ),
    ] {
        let (marked, labels) = mark_labels(text, &[label(form, name)]);
        assert_eq!(labels, 1, "{text}");
        assert_eq!(counted_words(&marked), ["Good", "morning"], "{text}");
    }
}

#[test]
fn a_name_alone_in_its_line_is_a_label_when_speech_follows() {
    let text = "CLARA\nEntra.\nCLARA\nCENA II";
    let (marked, labels) = mark_labels(text, &[label(SpeakerLabelForm::Line, "CLARA")]);
    assert_eq!(labels, 1);
    assert_eq!(counted_words(&marked), ["Entra", "CLARA", "CENA", "II"]);
}

#[test]
fn speakers_alternate_and_other_beginnings_do_not() {
    let dialogue = "Ann: One.\nBob: Two.\nAnn: Three.\nBob: Four.\nAnn: Five.\nBob: Six.";
    let found = recurring_labels(dialogue).unwrap();
    assert!(found.speakers);
    assert_eq!(names(&found.labels), [("Ann", 3), ("Bob", 3)]);
    assert_eq!(found.labels[0].tokens, 3);

    let notes = "Note: One.\nNote: Two.\nNote: Three.\nNote: Four.\nNote: Five.\nNote: Six.";
    let found = recurring_labels(notes).unwrap();
    assert!(!found.speakers);
    assert_eq!(names(&found.labels), [("Note", 6)]);

    assert_eq!(recurring_labels("Ann: One.\nBob: Two."), None);
}

#[test]
fn a_written_label_finds_the_others_of_its_form() {
    let text = "PT – Good morning.\nJF – Good morning.\nPT – And you?\nPt – no\n2 – no";
    assert_eq!(names(&same_form(text, "PT –")), [("PT –", 2), ("JF –", 1)]);
    let one = count_chosen(text, &[label(SpeakerLabelForm::Written, "PT –")]);
    assert_eq!((one[0].count, one[0].tokens), (2, 2));
    assert_eq!(
        names(&same_form("Q1. a\nQ2. b", "Q1.")),
        [("Q1.", 1), ("Q2.", 1)]
    );
    assert!(same_form(text, " ").is_empty());
}

#[test]
fn pages_are_marked_as_one_text() {
    let pages = [
        "One.\nCLARA".to_string(),
        String::new(),
        "Entra.".to_string(),
    ];
    let marked = mark_pages(&pages, &[label(SpeakerLabelForm::Line, "CLARA")]);
    assert_eq!(counted_words(&marked[0]), ["One"]);
}

#[test]
fn a_text_without_labels_is_read_as_before() {
    let text = "Yes, 3.14 don't – well-being.";
    let (marked, labels) = mark_labels(text, &[label(SpeakerLabelForm::Colon, "Paul")]);
    assert_eq!((marked.as_str(), labels), (text, 0));
}
