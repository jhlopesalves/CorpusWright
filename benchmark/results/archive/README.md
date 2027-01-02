# Statistical research records

The compressed records preserve the full measurements behind the compact summaries in `../final/`. The separate source archive preserves the tracked files of the six historical revisions cited by those records and by the website's examples. Neither archive contains private draw-level membership records.

`../final/replay-archive.json` gives SHA-256 checksums and byte counts for both the original records and the committed summaries. The two sets of hashes are distinct because the summaries omit the ordered chance draws of the ranked and exact-share collocate replays. All retained values are unchanged.

The source archive contains ordered binary Git patches from the publicly available base revision `9e6c4e21f2e8e7540333ed11ffeb1e455500ca89`. Its manifest gives each patch's SHA-256 and the exact resulting tree, independent of the availability of the historical commit. The SHA-256 of the tree listing (`git ls-tree -r -z TREE`) is a further fingerprint of each tracked source snapshot. The recorded commit identifiers in the research records describe the original runs.

To reconstruct a historical source snapshot in a separate clone:

1. Check out the base revision.
2. Extract `statistical-source-patches.zip` to a separate directory, and verify its SHA-256 against the record manifest.
3. Read the archive manifest in order. Verify each patch's SHA-256 and apply it with `git apply --index --binary PATH`, where PATH is the extracted patch.
4. After each application, compare `git write-tree` with the corresponding tree in the manifest and verify the tree listing fingerprint. Stop at the desired recorded revision.

This reconstructs its tracked contents without inventing new historical commits. The measurement archive retains the original file bytes; the compacting program in `benchmark/compact_replays.py` reproduces the committed summaries from those files.
