use super::*;
use crate::analysis::test_support::*;

/// Name, path and source paths of each group, so that no test depends on the order of the IDs.
type GroupSummary<'corpus> = (
    Option<&'corpus str>,
    Option<&'corpus str>,
    Vec<&'corpus str>,
);

fn summarise<'corpus>(
    corpus: &'corpus AnalysisCorpus,
    groups: &'corpus [DocumentGroup],
) -> Vec<GroupSummary<'corpus>> {
    groups
        .iter()
        .map(|group| {
            (
                group.name.as_deref(),
                group.path.as_deref(),
                group
                    .document_ids
                    .iter()
                    .map(|&id| corpus.document_summary(id).unwrap().source_path.as_str())
                    .collect(),
            )
        })
        .collect()
}

/// Groups documents of one token each, so that equal sizes leave the order to the paths.
fn assert_groups(paths: &[&str], expected: &[GroupSummary<'_>]) {
    let texts = paths.iter().map(|path| (*path, "one")).collect::<Vec<_>>();
    let corpus = corpus_for(&texts);
    let groups = query_document_groups(&corpus);
    assert_eq!(summarise(&corpus, &groups), expected, "{paths:?}");
}

#[test]
fn groups_take_the_first_folder_that_documents_do_not_share() {
    // The same rows hold at the root, under any shared folder and on a Windows drive.
    for (base, separator) in [
        ("/", "/"),
        ("/home/ana/texts/", "/"),
        (r"C:\", r"\"),
        (r"\\?\C:\Users\Ana\", r"\"),
        (r"\\?\UNC\server\share\", r"\"),
    ] {
        let path = |relative: &str| format!("{base}{}", relative.replace('/', separator));

        let (spoken, written) = (path("spoken/a.txt"), path("written/b.txt"));
        assert_groups(
            &[&spoken, &written],
            &[
                (Some("spoken"), Some(&path("spoken")), vec![&spoken]),
                (Some("written"), Some(&path("written")), vec![&written]),
            ],
        );

        let (spoken, written) = (path("corpus/spoken/a.txt"), path("corpus/written/x/b.txt"));
        assert_groups(
            &[&spoken, &written],
            &[
                (Some("spoken"), Some(&path("corpus/spoken")), vec![&spoken]),
                (
                    Some("written"),
                    Some(&path("corpus/written")),
                    vec![&written],
                ),
            ],
        );

        let (spoken, loose) = (path("spoken/a.txt"), path("b.txt"));
        assert_groups(
            &[&spoken, &loose],
            &[
                (Some("spoken"), Some(&path("spoken")), vec![&spoken]),
                (None, None, vec![&loose]),
            ],
        );

        assert_groups(&[&path("a.txt"), &path("b.txt")], &[]);
        assert_groups(&[&path("corpus/a.txt"), &path("corpus/b.txt")], &[]);
    }
}

#[test]
fn fewer_than_two_documents_have_no_groups() {
    assert_groups(&[], &[]);
    assert_groups(&["/home/ana/spoken/a.txt"], &[]);
}

#[test]
fn separate_folders_are_groups_even_when_their_subfolders_look_like_registers() {
    let (first, second) = ("/home/ana/one/spoken/a.txt", "/home/ana/two/written/b.txt");
    assert_groups(
        &[first, second],
        &[
            (Some("one"), Some("/home/ana/one"), vec![first]),
            (Some("two"), Some("/home/ana/two"), vec![second]),
        ],
    );
}

#[test]
fn unrelated_places_take_the_first_folder_where_they_differ() {
    let (home, media) = ("/home/ana/spoken/a.txt", "/media/disc/written/b.txt");
    assert_groups(
        &[home, media],
        &[
            (Some("home"), Some("/home"), vec![home]),
            (Some("media"), Some("/media"), vec![media]),
        ],
    );
}

#[test]
fn documents_with_the_same_file_name_stay_in_their_own_folders() {
    let (spoken, written) = ("/texts/spoken/a.txt", "/texts/written/a.txt");
    assert_groups(
        &[spoken, written],
        &[
            (Some("spoken"), Some("/texts/spoken"), vec![spoken]),
            (Some("written"), Some("/texts/written"), vec![written]),
        ],
    );
}

#[test]
fn windows_drives_share_nothing_and_never_name_a_group() {
    let (first, second) = (r"\\?\C:\one\spoken\a.txt", r"\\?\D:\two\written\b.txt");
    assert_groups(
        &[first, second],
        &[
            (Some("one"), Some(r"\\?\C:\one"), vec![first]),
            (Some("two"), Some(r"\\?\D:\two"), vec![second]),
        ],
    );

    // The path tells two folders of the same name apart.
    let (first, second) = (r"\\?\C:\corpus\a.txt", r"\\?\D:\corpus\b.txt");
    assert_groups(
        &[first, second],
        &[
            (Some("corpus"), Some(r"\\?\C:\corpus"), vec![first]),
            (Some("corpus"), Some(r"\\?\D:\corpus"), vec![second]),
        ],
    );

    // A file on the drive itself has no folder, on whichever drive it is.
    let (first, second, third) = (r"\\?\C:\a.txt", r"\\?\D:\b.txt", r"\\?\D:\spoken\c.txt");
    assert_groups(&[first, second], &[]);
    assert_groups(
        &[first, second, third],
        &[
            (None, None, vec![first, second]),
            (Some("spoken"), Some(r"\\?\D:\spoken"), vec![third]),
        ],
    );
}

#[test]
fn network_shares_never_name_a_group() {
    let (first, second) = (
        r"\\?\UNC\server\first\spoken\a.txt",
        r"\\?\UNC\server\second\written\b.txt",
    );
    assert_groups(
        &[first, second],
        &[
            (
                Some("spoken"),
                Some(r"\\?\UNC\server\first\spoken"),
                vec![first],
            ),
            (
                Some("written"),
                Some(r"\\?\UNC\server\second\written"),
                vec![second],
            ),
        ],
    );
}

#[test]
fn a_backslash_in_a_unix_folder_name_does_not_split_it() {
    let (first, second) = (r"/texts/a\b/a.txt", r"/texts/a\c/b.txt");
    assert_groups(
        &[first, second],
        &[
            (Some(r"a\b"), Some(r"/texts/a\b"), vec![first]),
            (Some(r"a\c"), Some(r"/texts/a\c"), vec![second]),
        ],
    );
}

#[test]
fn groups_start_with_the_most_tokens_and_cover_every_document() {
    let corpus = corpus_for(&[
        ("/c/small/a.txt", "one"),
        ("/c/large/b.txt", "one two three"),
        ("/c/large/deep/c.txt", "one two"),
        ("/c/loose.txt", "one two three four"),
    ]);
    let groups = query_document_groups(&corpus);

    assert_eq!(
        groups
            .iter()
            .map(|group| (
                group.name.as_deref(),
                group.document_ids.len(),
                group.token_count
            ))
            .collect::<Vec<_>>(),
        [(Some("large"), 2, 5), (None, 1, 4), (Some("small"), 1, 1)]
    );
    let mut ids = groups
        .iter()
        .flat_map(|group| group.document_ids.iter().copied())
        .collect::<Vec<_>>();
    ids.sort_unstable();
    assert_eq!(ids, (0..corpus.document_count()).collect::<Vec<_>>());
    assert_eq!(
        groups.iter().map(|group| group.token_count).sum::<u64>(),
        corpus.overview().total_tokens
    );
}
