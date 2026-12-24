/**
 * Composes the views of an analysis and the analytical feature cards.
 *
 * Backend modules own measures and bounded queries. This shell owns the change of view and the
 * transitions between corpus generations.
 */
import { type AnalysisInputSource, cancelConcordance } from "../ipc";
import { BOOLEAN_CLEANING_CONFIG_KEYS } from "../../prepare/cleaning/config";
import { dom } from "../../../app/dom";
import { effectiveCleaningConfig } from "../../prepare/cleaning/effective-config";
import { DEFAULT_FREQUENCY_RATE_SCALE } from "../frequency/model";
import type { ProjectLanguage } from "../../../generated/ProjectLanguage.js";
import { projectLanguageLabel } from "../../project/creation-dialog";
import { openProjectSource } from "../../prepare/corpus/file-list";
import { findProjectSource, sourceHasExtractedText } from "../../prepare/sources";
import { state, type ViewId } from "../../../app/state";
import { initViewNavigation, renderViewNavigation } from "../../../app/view-navigation";
import { CorpusScreen } from "../corpus/screen";
import type { AnalysisScreenState } from "../states";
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
  renderAnalyseStatus,
  renderAnalysisNotice,
  resetAnalysisBuildStateForWorkbench,
} from "./build";
import {
  applyFrequencyFileScope,
  clearFrequencyFiles,
  closeFrequencyFilesModal,
  handleFrequencyFilesListChange,
  handleFrequencyModalKeydown,
  handleFrequencyModeClick,
  handleFrequencyRateScaleChange,
  handleFrequencySortClick,
  handleFrequencyTableClick,
  handleFrequencyTableKeydown,
  openFrequencyFilesModal,
  refreshFrequencyPage,
  scheduleFrequencyDocumentsRefresh,
  scheduleFrequencyRefresh,
  selectAllFrequencyFiles,
  showNextFrequencyDocumentsPage,
  showNextFrequencyPage,
  showPreviousFrequencyDocumentsPage,
  showPreviousFrequencyPage,
  syncFrequencyAnnotationControls,
  syncFrequencyCaseFoldToggle,
  syncFrequencyStopwordsToggle,
} from "./frequency";
import {
  handleConcordanceCollocationAggregationControlChange,
  handleConcordanceCollocationMeasureChange,
  handleConcordanceCollocationPresentationControlChange,
  handleConcordanceCollocationSortClick,
  handleConcordanceCollocationsShowMore,
  handleConcordancePositionProfileModeClick,
  markConcordanceCollocationsForAggregationChange,
  syncConcordanceCollocationStopwordsToggle,
} from "./concordance/collocations";
import { initTextChoice, textChoice } from "./scope";
import {
  handleConcordanceExpansionEscape,
  handleConcordancePageSizeChange,
  handleConcordanceSortChange,
  handleConcordanceWindowChange,
  showNextConcordancePage,
  showPreviousConcordancePage,
} from "./concordance/lines";
import {
  handleConcordanceCaseChange,
  handleClearConcordanceLinesContextFilter,
  handleConcordanceQueryInput,
  initialiseConcordanceState,
  refreshConcordance,
  resetConcordanceForFrequencyScopeChange,
  renderConcordance,
  runConcordanceSearch,
} from "./concordance/shared";

/** The elements that scroll in each view. */
const VIEW_SCROLLERS: Record<ViewId, HTMLElement[]> = {
  prepare: [],
  corpus: [dom.corpusView],
  words: [dom.wordsView],
  search: [dom.analyseWorkbench],
};

const viewScrollPositions = new Map<ViewId, number[]>();
let corpusScreen: CorpusScreen | null = null;
let wordsScreen: WordsScreen | null = null;

export function pluralise(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

export function activeProjectLanguageCode(): ProjectLanguage | null {
  return state.activeProject?.language ?? null;
}

export function activeProjectLanguageLabel(): string {
  const language = activeProjectLanguageCode();
  return language ? projectLanguageLabel(language) : "Not available";
}

export function processedSourceCount(): number {
  if (state.activeProject) {
    return state.projectSourceSummary?.processed_count ?? 0;
  }
  return state.projectSources.filter((source) =>
    source.status === "processed" || source.status === "processed_with_warnings"
  ).length;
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

export function formatFixedNumber(value: number, fractionDigits: number): string {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

export function inputTextSourceLabel(inputTextSource: AnalysisInputSource): string {
  switch (inputTextSource) {
    case "processed": return "processed text";
    case "processedWithSourceTextFallback": return "processed text with source-text fallback";
    case "sourceTextFallback": return "source-text fallback";
  }
}

function appendSummaryRow(labelText: string, valueText: string): void {
  const label = document.createElement("dt");
  label.textContent = labelText;

  const value = document.createElement("dd");
  value.textContent = valueText;

  dom.analyseProjectSummary.append(label, value);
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

function renderProjectSummary(): void {
  const sourceCount = prepareSourceCount() ?? 0;
  const fileCount = state.activeProject ? state.projectCorpusFileCount : state.allFiles.length;
  const processedCount = processedSourceCount();
  const extractedCount = extractedTextSourceCount();

  dom.analyseProjectSummary.replaceChildren();
  appendSummaryRow("Project", state.activeProject?.name ?? "No project open");
  appendSummaryRow("Project language", activeProjectLanguageLabel());
  appendSummaryRow("Sources", pluralise(sourceCount, "source"));
  appendSummaryRow("Files loaded", pluralise(fileCount, "file"));
  appendSummaryRow("Text available", `${extractedCount.toLocaleString()} of ${sourceCount.toLocaleString()} sources`);
  appendSummaryRow("Processed sources", pluralise(processedCount, "source"));
  if (state.cleanedTokenCountText) {
    appendSummaryRow(state.activeProject ? "Source token count" : "Cleaned token count", state.cleanedTokenCountText);
  }
}

/** Open Search with a word or phrase already searched. */
function searchFor(query: string, caseSensitive = false): void {
  dom.concordanceQueryInput.value = query;
  dom.concordanceCaseSensitiveInput.checked = caseSensitive;
  showView("search");
  runConcordanceSearch();
  dom.concordanceQueryInput.focus();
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

export function renderCorpusView(): void {
  corpusScreen ??= new CorpusScreen(dom.corpusView, {
    build: () => void handleBuildAnalysisCorpus(),
    openPrepare: () => showView("prepare"),
    search: (query) => searchFor(query),
    openText,
    chooseSubcorpus: (index) => {
      if (textChoice.scope.subcorpus === index) textChoice.chooseWhole();
      else textChoice.chooseSubcorpus(index);
    },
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
    build: {
      config: state.analysisConfig!,
      corpusVersion: state.currentCorpusVersion,
      language: activeProjectLanguageCode(),
      ask: askAnalysis,
    },
    scope: textChoice.scope,
    subcorpora: textChoice.subcorpora,
    annotation: currentAnnotationState(),
    languages: analysedLanguages(),
  });
}

let askedScope = textChoice.scope;

/** Both screens ask their questions again about the texts that are now chosen. */
function handleTextChoice(): void {
  if (state.activeView === "corpus") renderCorpusView();
  renderWordsView();
  if (!state.analysisCorpus || askedScope === textChoice.scope) return;
  askedScope = textChoice.scope;
  resetConcordanceForFrequencyScopeChange();
  markConcordanceCollocationsForAggregationChange();
  if (dom.concordanceQueryInput.value.trim() !== "") void refreshConcordance();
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
  renderAnalyseStatus();
  renderAnalysisNotice();
  renderProjectSummary();
  renderConcordance();
}

function showView(view: ViewId): void {
  viewScrollPositions.set(state.activeView, VIEW_SCROLLERS[state.activeView].map((element) => element.scrollTop));
  state.activeView = view;

  const analyseIsActive = view === "search";
  dom.prepareWorkbench.classList.toggle("hidden", view !== "prepare");
  dom.corpusView.classList.toggle("hidden", view !== "corpus");
  dom.wordsView.classList.toggle("hidden", view !== "words");
  dom.analyseWorkbench.classList.toggle("hidden", !analyseIsActive);
  dom.prepareWorkbench.setAttribute("aria-hidden", String(view !== "prepare"));
  dom.corpusView.setAttribute("aria-hidden", String(view !== "corpus"));
  dom.wordsView.setAttribute("aria-hidden", String(view !== "words"));
  dom.analyseWorkbench.setAttribute("aria-hidden", String(!analyseIsActive));
  dom.frequencySection.classList.add("hidden");
  dom.concordanceSection.classList.toggle("hidden", view !== "search");

  const projectOpen = !dom.projectWorkspace.classList.contains("hidden");
  renderViewNavigation(projectOpen ? view : null);
  refreshPrepareCockpit();
  if (view === "words") wordsScreen?.opened();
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
  showView("prepare");
  viewScrollPositions.clear();
}

export function refreshAnalyseWorkbench(): void {
  refreshPrepareCockpit();
  if (state.activeView !== "prepare") {
    renderAnalyseWorkbench();
  }
}

function handleAnnotationLayerClick(event: Event): void {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-annotation-layer-action]");
  if (!button || button.disabled) {
    return;
  }
  void handleAnnotationLayerAction();
}

export function initWorkbenches(): void {
  window.addEventListener("corpuswright:project-sources-updated", () => {
    refreshAnalyseWorkbench();
  });

  initViewNavigation((view) => {
    if (view !== state.activeView) showView(view);
  });

  dom.analyseBuildButton.addEventListener("click", () => {
    void handleBuildAnalysisCorpus();
  });
  dom.concordanceSearchButton.addEventListener("click", runConcordanceSearch);
  dom.concordanceCancelButton.addEventListener("click", () => {
    void cancelConcordance();
  });
  dom.concordanceQueryInput.addEventListener("input", handleConcordanceQueryInput);
  dom.concordanceQueryInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      runConcordanceSearch();
    }
  });
  dom.concordanceWindowInput.addEventListener("change", handleConcordanceWindowChange);
  dom.concordanceCaseSensitiveInput.addEventListener("change", handleConcordanceCaseChange);
  dom.concordanceSort1Select.addEventListener("change", () => handleConcordanceSortChange(1));
  dom.concordanceSort2Select.addEventListener("change", () => handleConcordanceSortChange(2));
  dom.concordanceSort3Select.addEventListener("change", () => handleConcordanceSortChange(3));
  dom.concordancePageSizeInput.addEventListener("change", handleConcordancePageSizeChange);
  dom.concordanceFilesButton.addEventListener("click", openFrequencyFilesModal);
  dom.concordancePagePreviousButton.addEventListener("click", showPreviousConcordancePage);
  dom.concordancePageNextButton.addEventListener("click", showNextConcordancePage);
  dom.concordanceLinesFilterClear.addEventListener("click", handleClearConcordanceLinesContextFilter);
  dom.concordanceCollocationSpanInput.addEventListener("change", handleConcordanceCollocationAggregationControlChange);
  dom.concordanceCollocationDirectionSelect.addEventListener("change", handleConcordanceCollocationAggregationControlChange);
  dom.concordanceCollocationMeasureSelect.addEventListener("change", handleConcordanceCollocationMeasureChange);
  dom.concordanceCollocationMinO11Input.addEventListener("change", handleConcordanceCollocationPresentationControlChange);
  dom.concordanceCollocationMinFreqInput.addEventListener("change", handleConcordanceCollocationPresentationControlChange);
  dom.concordanceCollocationsTableHead.addEventListener("click", handleConcordanceCollocationSortClick);
  dom.concordanceCollocationsTableHead.addEventListener("click", handleConcordancePositionProfileModeClick);
  dom.concordanceCollocationsMoreButton.addEventListener("click", handleConcordanceCollocationsShowMore);
  document.addEventListener("keydown", handleConcordanceExpansionEscape);
  syncConcordanceCollocationStopwordsToggle();
  dom.concordanceCollocationHideStopwordsInput.addEventListener("change", () => {
    syncConcordanceCollocationStopwordsToggle();
    handleConcordanceCollocationPresentationControlChange();
  });
  dom.frequencySearchInput.addEventListener("input", scheduleFrequencyRefresh);
  dom.frequencyMatchModeSelect.addEventListener("change", () => void refreshFrequencyPage());
  dom.frequencyMinInput.addEventListener("input", scheduleFrequencyRefresh);
  dom.frequencyGroupBySelect.addEventListener("change", () => {
    syncFrequencyAnnotationControls();
    syncFrequencyCaseFoldToggle();
    void refreshFrequencyPage();
  });
  dom.frequencyRateScaleSelect.value = DEFAULT_FREQUENCY_RATE_SCALE;
  syncFrequencyAnnotationControls();
  syncFrequencyCaseFoldToggle();
  dom.frequencyCaseFoldInput.addEventListener("change", () => {
    syncFrequencyCaseFoldToggle();
    void refreshFrequencyPage();
  });
  dom.frequencyPosFilterSelect.addEventListener("change", () => void refreshFrequencyPage());
  dom.frequencyTokenClassSelect.addEventListener("change", () => void refreshFrequencyPage());
  dom.frequencyRateScaleSelect.addEventListener("change", handleFrequencyRateScaleChange);
  syncFrequencyStopwordsToggle();
  dom.frequencyHideStopwordsInput.addEventListener("change", () => {
    syncFrequencyStopwordsToggle();
    void refreshFrequencyPage();
  });
  dom.frequencyFilesButton.addEventListener("click", openFrequencyFilesModal);
  dom.frequencyModeTabs.addEventListener("click", handleFrequencyModeClick);
  dom.frequencyAnnotationLayer.addEventListener("click", handleAnnotationLayerClick);
  dom.frequencyTableHead.addEventListener("click", handleFrequencySortClick);
  dom.frequencyTableBody.addEventListener("click", handleFrequencyTableClick);
  dom.frequencyTableBody.addEventListener("keydown", handleFrequencyTableKeydown);
  dom.frequencyPagePreviousButton.addEventListener("click", showPreviousFrequencyPage);
  dom.frequencyPageNextButton.addEventListener("click", showNextFrequencyPage);
  dom.frequencyFilesSearchInput.addEventListener("input", scheduleFrequencyDocumentsRefresh);
  dom.frequencyFilesList.addEventListener("change", handleFrequencyFilesListChange);
  dom.frequencyFilesSelectAllButton.addEventListener("click", selectAllFrequencyFiles);
  dom.frequencyFilesClearAllButton.addEventListener("click", clearFrequencyFiles);
  dom.frequencyFilesPreviousButton.addEventListener("click", showPreviousFrequencyDocumentsPage);
  dom.frequencyFilesNextButton.addEventListener("click", showNextFrequencyDocumentsPage);
  dom.frequencyFilesApplyButton.addEventListener("click", applyFrequencyFileScope);
  dom.frequencyFilesCancelButton.addEventListener("click", closeFrequencyFilesModal);
  dom.frequencyFilesCloseButton.addEventListener("click", closeFrequencyFilesModal);
  document.addEventListener("keydown", handleFrequencyModalKeydown);

  initTextChoice();
  textChoice.onChange(handleTextChoice);
  void initialiseAnalysisBuildState();
  void initialiseConcordanceState();
}
