//! Builds the portable catalogue counts and annotation cache from a published package.
use anyhow::{Context, Result, anyhow, bail};
use corpuswright_core::analysis::commands::AnalysisBuildEnvironment;
use corpuswright_core::analysis::{
    AnnotationLayerBuildOptions, CorpusOverviewContext, build_analysis_corpus,
    build_and_write_annotation_cache_with_reusable_surface_corpus, query_document_groups,
    resolve_analysis_input,
};
use corpuswright_core::annotation::cache::{
    ANNOTATION_LAYER_CACHE_FILE_VERSION, attach_packaged_annotation,
};
use corpuswright_core::playground::CorpusPackage;
use corpuswright_core::sources::cache::{
    CacheEntry, DocumentTextMode, document_text_from_cache_entry,
};
use corpuswright_core::support::hash::sha256_hex;
use corpuswright_core::{
    CancellationToken, CleaningConfig, ProjectLanguage, resolve_effective_document_languages,
};
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::process::Command;

pub(super) fn annotate(
    package_path: &Path,
    output: &Path,
    model_dir: &Path,
    core_revision: &str,
) -> Result<()> {
    let package = CorpusPackage::read(&fs::read(package_path)?).map_err(|e| anyhow!(e))?;
    let language: ProjectLanguage = serde_json::from_value(package.metadata["language"].clone())?;
    let records: Vec<_> = package
        .texts
        .iter()
        .map(|text| text.record.clone())
        .collect();
    let by_path: HashMap<_, _> = package
        .texts
        .iter()
        .map(|text| (&text.record.source_path, text))
        .collect();
    let language_overrides = resolve_effective_document_languages(language, &records);
    let cleaning = CleaningConfig::default();
    let load = |record: &corpuswright_core::DocumentRecord| {
        let text = by_path
            .get(&record.source_path)
            .ok_or("Missing package text.")?;
        let raw = CacheEntry {
            extracted_text: text.text.clone(),
            warnings: Vec::new(),
            page_count: None,
            page_texts: None,
        };
        Ok(resolve_analysis_input(
            record,
            &cleaning,
            |record, config| {
                document_text_from_cache_entry(
                    record,
                    config,
                    DocumentTextMode::Processed,
                    raw.clone(),
                    None,
                )
                .map(|v| v.text)
            },
            |record, config| {
                document_text_from_cache_entry(
                    record,
                    config,
                    DocumentTextMode::Original,
                    raw.clone(),
                    None,
                )
                .map(|v| v.text)
            },
        ))
    };
    fs::create_dir_all(output)?;
    let cache_root = output.join(".annotation-build");
    fs::create_dir_all(&cache_root)?;
    let options = AnalysisBuildEnvironment {
        built_at: "1970-01-01T00:00:00Z".into(),
        overview_context: CorpusOverviewContext {
            sources_in_project: Some(records.len()),
            sources_with_warnings: None,
            failed_sources: 0,
            config_version: None,
            metadata_attached: false,
        },
        udpipe_model_dir: Some(model_dir.to_path_buf()),
        language_overrides: language_overrides.clone(),
        annotation_cache_root: Some(cache_root.clone()),
    }
    .options(package.sha256.clone(), &cleaning);
    let cancel = CancellationToken::new();
    let mut corpus = build_analysis_corpus(&records, options.clone(), &cancel, load, |_| {})?;
    if corpus.document_count() != records.len() {
        bail!("Analysis skipped a packaged text.");
    }
    let overview = corpus.overview().clone();
    let groups = query_document_groups(&corpus);
    let mut last = None;
    let report = build_and_write_annotation_cache_with_reusable_surface_corpus(
        &records,
        options,
        AnnotationLayerBuildOptions {
            udpipe_model_dir: Some(model_dir.into()),
            language_overrides: language_overrides.clone(),
        },
        &cancel,
        load,
        |progress| {
            let marker = (
                std::mem::discriminant(&progress.current_phase),
                progress.files_done / 100,
                progress.tokens_done / 100_000,
            );
            if last != Some(marker) {
                last = Some(marker);
                eprintln!("Annotation: {progress:?}");
            }
        },
        Some(&corpus),
    )?;
    let file_name = format!(
        "annotation-layer.v{}.json",
        ANNOTATION_LAYER_CACHE_FILE_VERSION
    );
    let raw_path = cache_root.join(&file_name);
    let raw = fs::read(&raw_path)?;
    attach_packaged_annotation(&mut corpus, &records, &language_overrides, &raw)
        .map_err(|e| anyhow!(e))?;
    if !corpus.overview().annotation_available || report.documents_annotated != records.len() {
        bail!("The attached annotation does not cover every packaged text.");
    }
    let compact = corpuswright_core::annotation::cache::packaged_ngram_lemmas(&raw)
        .map_err(|error| anyhow!(error))?;
    let restored = corpuswright_core::analysis::NgramsLemmaMap::from_tsv(&compact.to_tsv())
        .map_err(|error| anyhow!(error))?;
    if Some(restored) != corpuswright_core::analysis::NgramsLemmaMap::from_analysis_corpus(&corpus)
    {
        bail!("Compact lemmas differ from the full attached annotation.");
    }
    let gzip_name = format!("{file_name}.gz");
    let gzip_path = output.join(&gzip_name);
    // Node is already required by the repository. Its standard zlib produces a
    // deterministic gzip stream without introducing another Rust dependency.
    let status = Command::new("node").args(["-e", "const fs=require('node:fs'),zlib=require('node:zlib');fs.writeFileSync(process.argv[2],zlib.gzipSync(fs.readFileSync(process.argv[1]),{level:9}));"])
        .arg(&raw_path).arg(&gzip_path).status().context("Compress annotation")?;
    if !status.success() {
        bail!("Annotation compression failed.");
    }
    let compressed = fs::read(&gzip_path)?;
    let declared_groups: Vec<_> = package
        .texts
        .iter()
        .map(|text| text.credit.subcorpus.as_str())
        .collect();
    let subcorpora = if groups.is_empty() {
        vec![
            json!({"name": declared_groups.first().copied().unwrap_or(""), "tokens": overview.total_tokens, "texts": overview.document_count}),
        ]
    } else {
        groups.iter().map(|group| {
            // The analysis order is the package-path order and is also the
            // order of the credits. Keep catalogue labels instead of folder names.
            let label = group.document_ids.first().and_then(|index| declared_groups.get(*index)).copied();
            json!({"name": label, "folder": group.name, "tokens": group.token_count, "texts": group.document_ids.len()})
        }).collect()
    };
    for group in &groups {
        let first = group
            .document_ids
            .first()
            .and_then(|index| declared_groups.get(*index));
        if group
            .document_ids
            .iter()
            .any(|index| declared_groups.get(*index) != first)
        {
            bail!("Package subcorpus labels do not match the core's document groups.");
        }
    }
    let metadata = json!({
        "format": 1, "id": package.metadata["id"], "packageSha256": package.sha256,
        "coreVersion": env!("CARGO_PKG_VERSION"), "coreRevision": core_revision,
        "texts": overview.document_count, "tokens": overview.total_tokens, "types": overview.total_types,
        "subcorpora": subcorpora,
        "annotation": {"file": gzip_name, "bytes": compressed.len(), "sha256": sha256_hex(&compressed), "uncompressedBytes": raw.len()}
    });
    fs::write(
        output.join("analysis.json"),
        format!("{}\n", serde_json::to_string_pretty(&metadata)?),
    )?;
    println!("{}", serde_json::to_string(&metadata)?);
    Ok(())
}
