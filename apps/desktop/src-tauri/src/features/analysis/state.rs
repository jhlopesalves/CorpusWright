use crate::runtime::cancellation::ActiveCancellation;
use crate::runtime::identity::{AnalysisGeneration, AnalysisGenerationSequence};
use crate::runtime::sync::{read_checked, reset_to, write_checked};
pub(crate) use corpuswright_core::analysis::commands::AnalysisBuildRequest;
use corpuswright_core::analysis::{AnalysisCorpus, CorpusOverview};
use corpuswright_core::preparation::cleaning::CleaningConfig;
use corpuswright_core::sources::cache::ExtractionCache;
use serde::Serialize;
use std::sync::{Arc, RwLock};

pub(crate) const ANALYSIS_STATE_RESOURCE: &str = "analysis state";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AnalysisBuildStateKind {
    NotBuilt,
    Building,
    Ready,
    Stale,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AnalysisBuildProgressPayload {
    pub(crate) files_done: usize,
    pub(crate) files_total: usize,
    pub(crate) tokens_seen: u64,
    pub(crate) types_seen: usize,
    pub(crate) current_phase: corpuswright_core::analysis::AnalysisBuildPhase,
    pub(crate) elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AnalysisBuildStatus {
    pub(crate) state: AnalysisBuildStateKind,
    pub(crate) progress: Option<AnalysisBuildProgressPayload>,
    pub(crate) error: Option<String>,
    pub(crate) overview: Option<CorpusOverview>,
}

pub(crate) struct AnalysisStateInner {
    pub(crate) generation: AnalysisGeneration,
    pub(crate) state: AnalysisBuildStateKind,
    pub(crate) progress: Option<AnalysisBuildProgressPayload>,
    pub(crate) error: Option<String>,
    pub(crate) corpus: Option<Arc<AnalysisCorpus>>,
    pub(crate) preparation_cache: Option<ExtractionCache>,
}

impl AnalysisStateInner {
    pub(crate) fn not_built(generation: AnalysisGeneration) -> Self {
        Self {
            generation,
            state: AnalysisBuildStateKind::NotBuilt,
            progress: None,
            error: None,
            corpus: None,
            preparation_cache: None,
        }
    }
}

pub(crate) struct AnalysisState {
    pub(crate) inner: Arc<RwLock<AnalysisStateInner>>,
    pub(crate) cancel: ActiveCancellation,
    generations: AnalysisGenerationSequence,
}

impl AnalysisState {
    pub(crate) fn new() -> Self {
        Self {
            inner: Arc::new(RwLock::new(AnalysisStateInner::not_built(
                AnalysisGeneration::default(),
            ))),
            cancel: ActiveCancellation::new(),
            generations: AnalysisGenerationSequence::default(),
        }
    }

    pub(crate) fn next_generation(&self) -> AnalysisGeneration {
        self.generations.next()
    }

    pub(crate) fn corpus(
        &self,
        cleaning_config: &CleaningConfig,
    ) -> Result<Arc<AnalysisCorpus>, String> {
        let inner = read_checked(&self.inner, ANALYSIS_STATE_RESOURCE)?;
        if let Some(cache) = &inner.preparation_cache {
            cache.validate_preparation_digest(cleaning_config)?;
        }
        if inner.state == AnalysisBuildStateKind::Stale {
            return Err("The analysis corpus is stale because processing settings changed. Rebuild it before querying.".into());
        }
        corpuswright_core::analysis::commands::checked_corpus(
            inner.corpus.as_deref(),
            cleaning_config,
        )?;
        Ok(inner
            .corpus
            .as_ref()
            .expect("checked corpus exists")
            .clone())
    }

    /// Begin a build. The analysis before it stays in use until another one takes its place.
    pub(crate) fn begin_build(&self) -> Result<AnalysisGeneration, String> {
        let mut inner = write_checked(&self.inner, ANALYSIS_STATE_RESOURCE)?;
        inner.generation = self.next_generation();
        inner.state = AnalysisBuildStateKind::Building;
        inner.progress = None;
        inner.error = None;
        Ok(inner.generation)
    }

    pub(crate) fn finish_build(
        &self,
        corpus: AnalysisCorpus,
        preparation_cache: ExtractionCache,
    ) -> Result<(), String> {
        let mut inner = write_checked(&self.inner, ANALYSIS_STATE_RESOURCE)?;
        inner.state = AnalysisBuildStateKind::Ready;
        inner.error = None;
        inner.corpus = Some(Arc::new(corpus));
        inner.preparation_cache = Some(preparation_cache);
        Ok(())
    }

    /// A build that was cancelled leaves everything as it was before it.
    pub(crate) fn leave_build(&self) -> Result<(), String> {
        let mut inner = write_checked(&self.inner, ANALYSIS_STATE_RESOURCE)?;
        inner.state = if inner.corpus.is_some() {
            AnalysisBuildStateKind::Ready
        } else {
            AnalysisBuildStateKind::Cancelled
        };
        inner.progress = None;
        inner.error = None;
        Ok(())
    }

    /// After a build that failed there is no analysis.
    pub(crate) fn fail_build(&self, message: &str) -> Result<(), String> {
        let mut inner = write_checked(&self.inner, ANALYSIS_STATE_RESOURCE)?;
        inner.state = AnalysisBuildStateKind::Failed;
        inner.error = Some(message.to_string());
        inner.corpus = None;
        inner.preparation_cache = None;
        Ok(())
    }

    pub(crate) fn reusable_corpus_for_annotation(&self) -> Option<Arc<AnalysisCorpus>> {
        let Ok(inner) = read_checked(&self.inner, ANALYSIS_STATE_RESOURCE) else {
            return None;
        };
        if inner.state == AnalysisBuildStateKind::Ready {
            inner.corpus.clone()
        } else {
            None
        }
    }

    /// Cancel ongoing work and prevent even an old configuration from querying
    /// the corpus built before a persisted preparation decision changed.
    pub(crate) fn mark_stale(&self) {
        self.cancel.cancel();
        let generation = self.next_generation();
        if let Ok(mut inner) = self.inner.write() {
            let was_built = inner.corpus.is_some()
                || inner.state == AnalysisBuildStateKind::Building
                || inner.state == AnalysisBuildStateKind::Stale;
            *inner = AnalysisStateInner::not_built(generation);
            if was_built {
                inner.state = AnalysisBuildStateKind::Stale;
            }
        }
    }

    pub(crate) fn clear(&self) {
        self.cancel.cancel();
        reset_to(
            &self.inner,
            ANALYSIS_STATE_RESOURCE,
            AnalysisStateInner::not_built(self.next_generation()),
        );
    }

    pub(crate) fn status(&self, cleaning_config: &CleaningConfig) -> AnalysisBuildStatus {
        let inner = match read_checked(&self.inner, ANALYSIS_STATE_RESOURCE) {
            Ok(inner) => inner,
            Err(error) => {
                return AnalysisBuildStatus {
                    state: AnalysisBuildStateKind::Failed,
                    progress: None,
                    error: Some(error.into_command_error()),
                    overview: None,
                };
            }
        };
        if inner.state == AnalysisBuildStateKind::Building {
            return AnalysisBuildStatus {
                state: AnalysisBuildStateKind::Building,
                progress: inner.progress.clone(),
                error: None,
                overview: None,
            };
        }
        if let Some(cache) = &inner.preparation_cache
            && let Err(error) = cache.validate_preparation_digest(cleaning_config)
        {
            return AnalysisBuildStatus {
                state: AnalysisBuildStateKind::Stale,
                progress: None,
                error: Some(error),
                overview: None,
            };
        }
        let stale = inner
            .corpus
            .as_ref()
            .is_some_and(|corpus| corpus.is_stale_for_cleaning_config(cleaning_config));
        AnalysisBuildStatus {
            state: if stale {
                AnalysisBuildStateKind::Stale
            } else {
                inner.state
            },
            progress: inner.progress.clone(),
            error: inner.error.clone(),
            overview: (!stale)
                .then(|| {
                    inner
                        .corpus
                        .as_ref()
                        .map(|corpus| corpus.overview().clone())
                })
                .flatten(),
        }
    }
}
