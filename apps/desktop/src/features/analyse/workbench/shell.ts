import { initResultExport } from "../../result-export/panel";
/**
 * Composes the views of an analysis and the analytical feature cards.
 *
 * Backend modules own measures and bounded queries. This shell owns the change of view and the
 * transitions between corpus generations.
 */
import { type AnalysisInputSource, cancelConcordance, listen, type ConcordanceProgress } from "../ipc";
import { BOOLEAN_CLEANING_CONFIG_KEYS } from "../../prepare/cleaning/config";
import { dom } from "../../../app/dom";
import { effectiveCleaningConfig } from "../../prepare/cleaning/effective-config";
import type { ProjectLanguage } from "../../../generated/ProjectLanguage.js";
import { openProjectSource } from "../../prepare/corpus/file-list";
import { findProjectSource, sourceHasExtractedText } from "../../prepare/sources";
import { state, type ViewId } from "../../../app/state";
import { inBrowser } from "../../../app/surface";
import { initViewNavigation, renderViewNavigation } from "../../../app/view-navigation";
import { CorpusScreen } from "../corpus/screen";
import type { AnalysisScreenState } from "../states";
import type { Build } from "../words/lists";
import { KeynessScreen } from "../keyness/workspace";
import { NgramsScreen } from "../ngrams/screen";
import { SearchScreen } from "../search/screen";
import { WordsScreen } from "../words/screen";
import {
  analysedLanguages,
  analysisBuildState,
  analysisIsStale,
  analysisReplaced,
  askAnalysis,
  currentAnalysisNotice,
  currentAnalysisRun,
  currentAnnotationState,
  ensureAnnotationCacheAvailability,
  handleAnnotationLayerAction,
  handleBuildAnalysisCorpus,
  initialiseAnalysisBuildState,
  resetAnalysisBuildStateForWorkbench,
} from "./build";
import { analysedTexts, initTextChoice, textChoice } from "./scope";

/** The elements that scroll in each view. */
const VIEW_SCROLLERS: Record<ViewId, HTMLElement[]> = {
  prepare: [],
  corpus: [dom.corpusView],
  words: [dom.wordsView],
  search: [dom.searchView],
  ngrams: [dom.ngramsView],
  keyness: [dom.keynessView],
};

const viewScrollPositions = new Map<ViewId, number[]>();
let corpusScreen: CorpusScreen | null = null;
let wordsScreen: WordsScreen | null = null;
let searchScreen: SearchScreen | null = null;
let ngramsScreen: NgramsScreen | null = null;
let keynessScreen: KeynessScreen | null = null;

export function pluralise(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

export function activeProjectLanguageCode(): ProjectLanguage | null {
  return state.activeProject?.language ?? null;
}

function extractedTextSourceCount(): number {
  if (state.activeProject) {
    return state.projectSourceSummary?.extracted_text_count ?? 0;
  }
  return state.projectSources.filter(sourceHasExtractedText).length;
}

export function formatNumber(value: number, maximumFractionDigits = 0): string {
  return value.toLocaleString(undefined, { maximumFractionDigits });
}

export function inputTextSourceLabel(inputTextSource: AnalysisInputSource): string {
  switch (inputTextSource) {
    case "processed": return "processed text";
    case "processedWithSourceTextFallback": return "processed text with source-text fallback";
    case "sourceTextFallback": return "source-text fallback";
  }
}

function prepareSourceCount(): number | null {
  if (state.activeProject && state.projectSourceSummary === null) {
    return null;
  }
  return state.projectSourceSummary?.total_count ?? state.projectSources.length;
}

function activeCleaningItemCount(): number {
  const config = effectiveCleaningConfig();
  const enabledBooleanRules = BOOLEAN_CLEANING_CONFIG_KEYS
    .filter((key) => config[key])
    .length;
  const enabledStructuredRemovals = config.removal_rules
    .filter((rule) => rule.enabled)
    .length;
  return enabledBooleanRules
    + config.remove_patterns.length
    + enabledStructuredRemovals
    + config.replace_patterns.length;
}

function refreshPrepareCockpit(): void {
  const sourceCount = prepareSourceCount();
  const extractedCount = extractedTextSourceCount();
  const cleaningCount = activeCleaningItemCount();

  dom.prepareCockpitSourceCount.textContent = sourceCount === null
    ? (state.projectSourceQueryPending ? "Sources loading…" : "Loading source summary…")
    : pluralise(sourceCount, "source");
  dom.prepareCockpitCleaningSummary.textContent = cleaningCount === 0
    ? "Cleaning defaults"
    : pluralise(cleaningCount, "active cleaning item");
  dom.prepareProcessingStatus.textContent = sourceCount === null
    ? "Preview status pending"
    : sourceCount === 0
      ? "No sources"
      : `${formatNumber(extractedCount)} text available | Processed Text previews current settings`;
}

/** Open Search with a word or phrase already searched. */
function searchFor(query: string, caseSensitive = false): void {
  screenOfSearch().search(query, caseSensitive);
  if (state.activeView === "search") renderSearchView();
  else showView("search");
  searchScreen!.focusQuery();
}

/** Open Prepare with one text selected and its processed text in the preview. */
async function openText(sourcePath: string): Promise<boolean> {
  const project = state.activeProject;
  const source = await findProjectSource(sourcePath);
  if (!source) return false;
  // The reader may have gone elsewhere in the meantime.
  if (state.activeProject === project && state.activeView === "corpus") {
    showView("prepare");
    openProjectSource(source);
  }
  return true;
}

/** Choose a subcorpus for Words and Search, or release it. */
function chooseSubcorpus(index: number): void {
  if (textChoice.scope.subcorpus === index) textChoice.chooseWhole();
  else textChoice.chooseSubcorpus(index);
}

export function renderCorpusView(): void {
  corpusScreen ??= new CorpusScreen(dom.corpusView, {
    build: () => void handleBuildAnalysisCorpus(),
    openPrepare: () => showView("prepare"),
    search: (query) => searchFor(query),
    openText,
    chooseSubcorpus,
    compare: openKeyness,
  });
  corpusScreen.render({
    name: state.activeProject?.name ?? "",
    description: state.activeProject?.description ?? null,
    subcorpus: textChoice.scope.subcorpus,
    whole: textChoice.scope.ids === null,
    ...analysisScreenState(),
  });
}

function analysisScreenState(): AnalysisScreenState {
  return {
    overview: state.analysisCorpus,
    config: state.analysisConfig,
    stale: analysisIsStale(),
    notice: currentAnalysisNotice()?.message ?? null,
    ...analysisBuildState(),
  };
}

/** The build that the questions of Words and Search are about. */
function analysisBuild(): Build {
  return {
    config: state.analysisConfig!,
    corpusVersion: state.currentCorpusVersion,
    language: activeProjectLanguageCode(),
    ask: askAnalysis,
  };
}

/** Bring Words up to date if it is open. It is drawn when it is opened otherwise. */
export function renderWordsView(): void {
  if (state.activeView !== "words") return;
  ensureAnnotationCacheAvailability(state.analysisCorpus);
  wordsScreen ??= new WordsScreen(dom.wordsView, {
    build: () => void handleBuildAnalysisCorpus(),
    openPrepare: () => showView("prepare"),
    search: searchFor,
    annotate: () => void handleAnnotationLayerAction(),
  });
  wordsScreen.render({
    ...analysisScreenState(),
    run: currentAnalysisRun(),
    build: analysisBuild(),
    scope: textChoice.scope,
    subcorpora: textChoice.subcorpora,
    annotation: currentAnnotationState(),
    languages: analysedLanguages(),
  });
}

function screenOfSearch(): SearchScreen {
  searchScreen ??= new SearchScreen(dom.searchView, {
    build: () => void handleBuildAnalysisCorpus(),
    openPrepare: () => showView("prepare"),
    texts: analysedTexts,
    chooseSubcorpus,
    chooseScope: (scope) => textChoice.restore(scope),
    cancel: () => void cancelConcordance(),
  });
  return searchScreen;
}

/** Bring Search up to date if it is open. It is drawn when it is opened otherwise. */
export function renderSearchView(): void {
  if (state.activeView !== "search") return;
  screenOfSearch().render({
    ...analysisScreenState(),
    run: currentAnalysisRun(),
    build: analysisBuild(),
    scope: textChoice.scope,
    subcorpora: textChoice.subcorpora,
    project: state.activeProject?.name ?? "",
  });
}

/** Bring N-grams up to date when it is open. */
function renderNgramsView(): void {
  if (state.activeView !== "ngrams") return;
  ensureAnnotationCacheAvailability(state.analysisCorpus);
  ngramsScreen ??= new NgramsScreen(dom.ngramsView, {
    build: () => void handleBuildAnalysisCorpus(),
    openPrepare: () => showView("prepare"),
    annotate: () => void handleAnnotationLayerAction(),
  });
  ngramsScreen.render({
    ...analysisScreenState(), run: currentAnalysisRun(), build: analysisBuild(),
    scope: textChoice.scope, project: state.activeProject?.name ?? "",
    annotation: currentAnnotationState().kind, local: inBrowser(),
  });
}

/** Bring Keyness up to date when it is open. */
function renderKeynessView(): void {
  // Another view leaves its requests without a reader.
  if (state.activeView !== "keyness") { keynessScreen?.suspend(); return; }
  ensureAnnotationCacheAvailability(state.analysisCorpus);
  keynessScreen ??= new KeynessScreen(dom.keynessView, {
    build: () => void handleBuildAnalysisCorpus(),
    openPrepare: () => showView("prepare"),
    search: searchFor,
    annotate: () => void handleAnnotationLayerAction(),
  });
  keynessScreen.render({
    ...analysisScreenState(),
    run: currentAnalysisRun(),
    build: analysisBuild(),
    scope: textChoice.scope,
    subcorpora: textChoice.subcorpora,
    annotation: currentAnnotationState(),
    languages: analysedLanguages(),
  });
}

/** Open the comparison of subcorpora. */
export function openKeyness(): void {
  showView("keyness");
}

/** The views with lemmas or parts of speech follow the state of the annotation. */
export function renderAnnotatedViews(): void {
  renderWordsView();
  renderKeynessView();
}

/** The open view follows the choice of texts. Words and Search ask their questions again. */
function handleTextChoice(): void {
  if (state.activeView === "corpus") renderCorpusView();
  renderWordsView();
  renderSearchView();
  renderNgramsView();
  renderKeynessView();
}

/** Render the view that is open. The others render when opened. */
export function renderAnalyseWorkbench(): void {
  if (state.activeView === "prepare") return;
  if (state.activeView === "corpus") {
    renderCorpusView();
    return;
  }
  if (state.activeView === "words") {
    renderWordsView();
    return;
  }
  if (state.activeView === "keyness") renderKeynessView();
  else if (state.activeView === "ngrams") renderNgramsView();
  else renderSearchView();
}

function showView(view: ViewId): void {
  viewScrollPositions.set(state.activeView, VIEW_SCROLLERS[state.activeView].map((element) => element.scrollTop));
  state.activeView = view;

  dom.prepareWorkbench.classList.toggle("hidden", view !== "prepare");
  dom.corpusView.classList.toggle("hidden", view !== "corpus");
  dom.wordsView.classList.toggle("hidden", view !== "words");
  dom.searchView.classList.toggle("hidden", view !== "search");
  dom.ngramsView.classList.toggle("hidden", view !== "ngrams");
  dom.keynessView.classList.toggle("hidden", view !== "keyness");
  dom.prepareWorkbench.setAttribute("aria-hidden", String(view !== "prepare"));
  dom.corpusView.setAttribute("aria-hidden", String(view !== "corpus"));
  dom.wordsView.setAttribute("aria-hidden", String(view !== "words"));
  dom.searchView.setAttribute("aria-hidden", String(view !== "search"));
  dom.ngramsView.setAttribute("aria-hidden", String(view !== "ngrams"));
  dom.keynessView.setAttribute("aria-hidden", String(view !== "keyness"));

  const projectOpen = !dom.projectWorkspace.classList.contains("hidden");
  renderViewNavigation(projectOpen ? view : null);
  refreshPrepareCockpit();
  if (view === "words") wordsScreen?.opened();
  if (view !== "keyness") keynessScreen?.suspend();
  if (view !== "prepare") renderAnalyseWorkbench();

  const positions = viewScrollPositions.get(view) ?? [];
  VIEW_SCROLLERS[view].forEach((element, index) => {
    element.scrollTop = positions[index] ?? 0;
  });
}

/** Return to Prepare with nothing remembered, for a project that has just opened or closed. */
export function resetWorkbench(): void {
  resetAnalysisBuildStateForWorkbench();
  analysisReplaced();
  wordsScreen?.reset();
  searchScreen?.reset();
  ngramsScreen?.reset();
  keynessScreen?.reset();
  showView("prepare");
  viewScrollPositions.clear();
}

export function refreshAnalyseWorkbench(): void {
  refreshPrepareCockpit();
  if (state.activeView !== "prepare") {
    renderAnalyseWorkbench();
  }
}

/** The keys of Search: "/" goes to its field from any view, and the lines are read with the arrows, J and K. */
function handleSearchKeys(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  if (dom.projectWorkspace.classList.contains("hidden") || document.querySelector("dialog[open], [role='dialog']:not(.hidden, [hidden], #settings)")) return;
  if (state.activeView === "ngrams" && ngramsScreen?.key(event)) { event.preventDefault(); return; }
  if ((event.target as Element | null)?.closest("input, select, textarea, [role='menu']")) return;
  if (event.key === "/") {
    event.preventDefault();
    if (state.activeView !== "search") showView("search");
    searchScreen!.focusQuery();
    return;
  }
  // Settings stands beside the lines, and the keys pressed in it are its own.
  if ((event.target as Element | null)?.closest("#settings")) return;
  if (state.activeView === "search" && searchScreen?.key(event)) event.preventDefault();
}

export function initWorkbenches(): void {
  initResultExport({
    source:()=>state.activeView==="corpus"?corpusScreen?.exportSource()??null:state.activeView==="words"?wordsScreen?.exportSource()??null:state.activeView==="search"?searchScreen?.exportSource()??null:state.activeView==="ngrams"?ngramsScreen?.exportSource()??null:state.activeView==="keyness"?keynessScreen?.exportSource()??null:null,
    context:()=>state.activeProject&&state.analysisCorpus&&state.analysisConfig&&!analysisBuildState().building?{name:state.activeProject.name,overview:state.analysisCorpus,config:state.analysisConfig}:null,
  });
  window.addEventListener("corpuswright:project-sources-updated", () => {
    refreshAnalyseWorkbench();
  });

  initViewNavigation((view) => {
    if (view !== state.activeView) showView(view);
  });

  document.addEventListener("keydown", handleSearchKeys);
  void listen<ConcordanceProgress>("concordance-progress", ({ payload }) => searchScreen?.progress(payload));
  initTextChoice(openKeyness);
  textChoice.onChange(handleTextChoice);
  void initialiseAnalysisBuildState();
}
