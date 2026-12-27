//! Contractions taken apart before annotation.
//!
//! The UDPipe models learned from texts in which *do* is *de* + *o*, *don't* is *do* + *n't* and
//! *l'homme* is *l'* + *homme*. A whole contraction is a form that they have never seen. Each one
//! is therefore given to the model in its parts, and every part receives its lemma and its part of
//! speech. The token itself does not change.

use super::{AnnotatedToken, UniversalPos};
use regex::Regex;
use std::collections::HashMap;
use std::sync::LazyLock;

type Table = HashMap<&'static str, Vec<&'static str>>;

fn table(raw: &'static str) -> Table {
    raw.lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            Some((fields.next()?, fields.collect()))
        })
        .collect()
}

fn pattern(raw: &str) -> Regex {
    Regex::new(raw).expect("a fixed pattern")
}

static ENGLISH: LazyLock<Table> =
    LazyLock::new(|| table(include_str!("../../resources/contractions/en.tsv")));
static FRENCH: LazyLock<Table> =
    LazyLock::new(|| table(include_str!("../../resources/contractions/fr.tsv")));
static PORTUGUESE: LazyLock<Table> =
    LazyLock::new(|| table(include_str!("../../resources/contractions/pt.tsv")));

/// *it's*, *don't*, *we'll*.
static ENGLISH_CLITIC: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^([\w-]+?)(n['’]t|['’](?:s|re|m|ll|ve|d))$"));
/// *l'homme*, *qu'il*, *jusqu'au*. Lexical words such as *aujourd'hui* and *quelqu'un* stay whole.
static FRENCH_ELISION: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^((?:[cdjlmnst]|qu|jusqu|lorsqu|puisqu|quoiqu)['’])([\w-].*)$"));
/// *disse-lhe*, *fazê-lo*, *encontram-na*.
static PORTUGUESE_ENCLITIC: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"(?i)^(\w[\w-]+)-(me|te|se|nos|vos|lhes?|lh[oa]s?|l[oa]s?|n[oa]s?|[oa]s?)$")
});
/// *dir-se-ia*, *dar-lhe-ei*: the pronoun stands inside the verb.
static PORTUGUESE_MESOCLITIC: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)^(\w+)-(me|te|se|nos|vos|lhes?|l[oa]s?)-(ei|ás|á|emos|eis|ão|ia|ias|íamos|íeis|iam)$",
    )
});
/// *d'água*, *n'alma*, in older spelling also *d'elle*. A capital after the apostrophe is a name.
static PORTUGUESE_ELISION: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^([dDnN])['’](\p{Ll}\w*)$"));

/// The parts of a contraction as the models know them, or `None` when the word is not one.
pub(super) fn parts(language: &str, surface: &str) -> Option<Vec<String>> {
    match language {
        "en" => from_table(&ENGLISH, surface).or_else(|| {
            let found = ENGLISH_CLITIC.captures(surface)?;
            Some(vec![found[1].to_string(), straight(&found[2])])
        }),
        "fr" => from_table(&FRENCH, surface).or_else(|| {
            let found = FRENCH_ELISION.captures(surface)?;
            Some(followed_by(straight(&found[1]), language, &found[2]))
        }),
        "pt" => from_table(&PORTUGUESE, surface)
            .or_else(|| {
                let found = PORTUGUESE_MESOCLITIC.captures(surface)?;
                Some(vec![
                    format!("{}{}", &found[1], &found[3]),
                    found[2].to_string(),
                ])
            })
            .or_else(|| {
                let found = PORTUGUESE_ENCLITIC.captures(surface)?;
                let mut verb = whole_or_parts(language, &found[1]);
                // After a hyphen, *nos* and *na* are pronouns and not *em* + *os* and *em* + *a*.
                match found[2].to_lowercase().as_str() {
                    "lho" | "lha" | "lhos" | "lhas" => {
                        verb.extend(whole_or_parts(language, &found[2]));
                    }
                    _ => verb.push(found[2].to_string()),
                }
                Some(verb)
            })
            .or_else(|| {
                let found = PORTUGUESE_ELISION.captures(surface)?;
                let preposition = match &found[1] {
                    "d" => "de",
                    "D" => "De",
                    "n" => "em",
                    _ => "Em",
                };
                Some(followed_by(preposition.to_string(), language, &found[2]))
            }),
        _ => None,
    }
}

fn whole_or_parts(language: &str, word: &str) -> Vec<String> {
    parts(language, word).unwrap_or_else(|| vec![word.to_string()])
}

fn followed_by(first: String, language: &str, rest: &str) -> Vec<String> {
    std::iter::once(first)
        .chain(whole_or_parts(language, rest))
        .collect()
}

fn straight(part: &str) -> String {
    part.replace('’', "'")
}

/// The table is in lower case. A capital at the beginning goes to the first part, and a word in
/// capitals has its parts in capitals.
fn from_table(table: &Table, surface: &str) -> Option<Vec<String>> {
    let lower = surface.to_lowercase();
    let parts = table.get(lower.as_str())?;
    let mut letters = surface.chars();
    let initial = letters.next().is_some_and(char::is_uppercase);
    let capitals = initial && letters.clone().next().is_some() && letters.all(char::is_uppercase);
    Some(
        parts
            .iter()
            .enumerate()
            .map(|(index, part)| match index {
                _ if capitals => part.to_uppercase(),
                0 if initial => {
                    let mut letters = part.chars();
                    letters.next().map_or_else(String::new, |first| {
                        first.to_uppercase().chain(letters).collect()
                    })
                }
                _ => (*part).to_string(),
            })
            .collect(),
    )
}

/// Surfaces for which both whole and expanded readings are plausible.
pub(super) fn ambiguous(language: &str, surface: &str) -> bool {
    match language {
        "pt" => matches!(
            surface.to_lowercase().as_str(),
            "pelo" | "pela" | "pelos" | "pelas" | "consigo" | "nos"
        ),
        "fr" => matches!(surface.to_lowercase().as_str(), "du" | "des"),
        _ => false,
    }
}

/// Resolve competing readings using evidence from the whole and expanded
/// sentence. The rules were compared on Bosque and Sequoia training and
/// development material; uncertain forms retain their whole surface reading.
pub(super) fn should_split(
    language: &str,
    surface: &str,
    index: usize,
    whole: &[AnnotatedToken],
    split: &[AnnotatedToken],
) -> bool {
    use UniversalPos::{Adj, Adp, Aux, Cconj, Det, Noun, Num, Pron, Propn, Verb};
    let form = surface.to_lowercase();
    let previous = index.checked_sub(1);
    let wp = previous.and_then(|i| whole.get(i));
    let sp = previous.and_then(|i| split.get(i));
    let wn = whole.get(index + 1);
    let sn = split.get(index + 1);
    let w = &whole[index];
    let s = &split[index];
    let pos = |token: Option<&AnnotatedToken>| token.map(|t| t.upos);
    let wp_pos = pos(wp);
    let sp_pos = pos(sp);
    let wn_pos = pos(wn);
    let sn_pos = pos(sn);
    let wp_lemma = wp.map(|t| t.lemma.to_lowercase()).unwrap_or_default();
    let sp_lemma = sp.map(|t| t.lemma.to_lowercase()).unwrap_or_default();
    let verb = |p: Option<UniversalPos>| matches!(p, Some(Verb | Aux));
    let nominal =
        |p: Option<UniversalPos>| matches!(p, Some(Noun | Propn | Adj | Det | Num | Pron));
    if s.upos != Adp || s.further_parts.is_empty() {
        return false;
    }
    match (language, form.as_str()) {
        ("pt", "pelo" | "pela" | "pelos" | "pelas") => {
            // A determiner plus a whole noun/verb and a spurious split pronoun
            // is evidence for the lexical reading, as in o pelo do gato.
            !(wp_pos == Some(Det)
                && matches!(w.upos, Noun | Verb | Propn)
                && s.further_parts.last().is_some_and(|part| part.upos == Pron))
        }
        ("pt", "consigo") => verb(wp_pos) && verb(sp_pos) && !verb(wn_pos) && !verb(sn_pos),
        ("pt", "nos") => {
            if verb(sn_pos) {
                return false;
            }
            // The expanded reading can itself make the following verb look
            // like a noun, particularly following a subject or linker.
            !(w.upos == Pron
                && verb(wn_pos)
                && sn_pos == Some(Noun)
                && (matches!(wp_pos, Some(Pron | Adp))
                    || matches!(wp_lemma.as_str(), "não" | "já" | "quando" | "que")))
        }
        ("fr", "du" | "des") => {
            let de_governor = |lemma: &str| {
                matches!(
                    lemma,
                    "parler"
                        | "venir"
                        | "provenir"
                        | "dépendre"
                        | "disposer"
                        | "souvenir"
                        | "sortir"
                        | "partir"
                        | "résulter"
                        | "émaner"
                        | "dessaisir"
                        | "désaisir"
                        | "informer"
                        | "lors"
                        | "autour"
                        | "proche"
                        | "près"
                        | "loin"
                        | "besoin"
                        | "beaucoup"
                )
            };
            if de_governor(&wp_lemma) || de_governor(&sp_lemma) {
                return true;
            }
            let transitive = matches!(
                wp_lemma.as_str(),
                "boire"
                    | "manger"
                    | "inclure"
                    | "présenter"
                    | "administrer"
                    | "recevoir"
                    | "avoir"
                    | "attendre"
                    | "utiliser"
                    | "fournir"
                    | "subir"
                    | "donner"
                    | "prévenir"
                    | "conduire"
                    | "prendre"
            );
            if transitive
                && (verb(wp_pos) || verb(sp_pos) || matches!(wp_lemma.as_str(), "boire" | "manger"))
            {
                return false;
            }
            if form == "du" {
                // The contracted reading predominates even following verbs;
                // coordinated partitives are less certain.
                !(wp_pos == Some(Cconj) && sp_pos == Some(Cconj))
            } else {
                // A nominal reading of the preceding word supports a de
                // complement; a verb or preposition alone does not settle it.
                nominal(wp_pos) || nominal(sp_pos)
            }
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split(language: &str, surface: &str) -> String {
        whole_or_parts(language, surface).join(" ")
    }

    #[test]
    fn portuguese_contractions_and_pronouns_after_a_hyphen() {
        for (surface, expected) in [
            ("do", "de o"),
            ("Na", "Em a"),
            ("DO", "DE O"),
            ("À", "A a"),
            ("àquele", "a aquele"),
            ("naquilo", "em aquilo"),
            ("consigo", "com si"),
            ("disse-lhe", "disse lhe"),
            ("fazê-lo", "fazê lo"),
            ("encontram-nos", "encontram nos"),
            ("deu-lho", "deu lhe o"),
            ("dir-se-ia", "diria se"),
            ("dar-lhe-ei", "darei lhe"),
            ("d’água", "de água"),
            ("d'elle", "de elle"),
            ("D'Ávila", "D'Ávila"),
            ("guarda-chuva", "guarda-chuva"),
            ("TV-a", "TV a"),
            ("t-a", "t-a"),
            ("casa", "casa"),
        ] {
            assert_eq!(split("pt", surface), expected, "{surface}");
        }
    }

    #[test]
    fn english_clitics_with_either_apostrophe() {
        for (surface, expected) in [
            ("it's", "it 's"),
            ("don’t", "do n't"),
            ("can't", "ca n't"),
            ("won't", "wo n't"),
            ("we're", "we 're"),
            ("mother-in-law's", "mother-in-law 's"),
            ("Cannot", "Can not"),
            ("I'D", "I 'D"),
            ("O'Brien", "O'Brien"),
            ("o'clock", "o'clock"),
            ("its", "its"),
        ] {
            assert_eq!(split("en", surface), expected, "{surface}");
        }
    }

    #[test]
    fn french_contractions_and_elision() {
        for (surface, expected) in [
            ("du", "de le"),
            ("Aux", "À les"),
            ("l’homme", "l' homme"),
            ("qu'il", "qu' il"),
            ("jusqu'au", "jusqu' à le"),
            ("d'auxquelles", "d' à lesquelles"),
            ("aujourd'hui", "aujourd'hui"),
            ("quelqu'un", "quelqu'un"),
            ("la", "la"),
        ] {
            assert_eq!(split("fr", surface), expected, "{surface}");
        }
    }

    #[test]
    fn another_language_is_left_as_it_is() {
        assert_eq!(parts("es", "del"), None);
    }
}
