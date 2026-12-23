/**
 * Composes the Analyse workspace, Overview evidence, and analytical feature cards.
 *
 * Backend modules own measures and bounded queries. This shell owns the change of view, figure
 * curation, rendering recovery, and transitions between corpus generations.
 */
import katex from "katex";
import "katex/dist/katex.min.css";

import {
  type AnalysisInputSource,
  type CorpusOverview as AnalysisCorpus,
  type CorpusOverviewFinding,
  cancelConcordance,
  queryOverviewDistribution,
  queryOverviewDistributionEvidence,
  type OverviewDistributionEvidencePage,
  type OverviewDistributionMetric,
  type OverviewDistributionResult,
} from "../ipc";
import { BOOLEAN_CLEANING_CONFIG_KEYS } from "../../prepare/cleaning/config";
import { dom } from "../../../app/dom";
import { effectiveCleaningConfig } from "../../prepare/cleaning/effective-config";
import { DEFAULT_FREQUENCY_RATE_SCALE } from "../frequency/model";
import {
  overviewGlossary,
  type OverviewGlossaryEntry,
  type OverviewGlossaryId,
} from "../overview/glossary";
import {
  createOverviewFigure,
  createOverviewRangeControl,
  createOverviewSegmentedControl,
  replaceFigureSvg,
} from "../../../plots/figure";
import {
  FIGURE_INTERACTION_POLICIES,
  OverviewFigureController,
  type FigureControlState,
} from "../../../plots/figure-workbench";
import {
  buildCoverageGeometry,
  buildDispersionPlaneGeometry,
  buildDistributionDiagnosticGeometry,
  buildRankFrequencyGeometry,
  deriveCoverageBandShares,
  formatDispersionPlaneStats,
} from "../../../plots/model";
import {
  renderCoverageSvg,
  renderDispersionPlaneSvg,
  renderDistributionDiagnosticSvg,
  renderFigureStatusSvg,
  renderRankFrequencySvg,
} from "../../../plots/render";
import type { ProjectLanguage } from "../../../generated/ProjectLanguage.js";
import { projectLanguageLabel } from "../../project/creation-dialog";
import { openProjectSource } from "../../prepare/corpus/file-list";
import { findProjectSource, sourceHasExtractedText } from "../../prepare/sources";
import { state, type ViewId } from "../../../app/state";
import { initViewNavigation, renderViewNavigation } from "../../../app/view-navigation";
import { CorpusScreen } from "../corpus/screen";
import {
  analysisBuildState,
  analysisIsStale,
  currentAnalysisNotice,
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
  renderFrequencyList,
  resetFrequencyCorpusState,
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
  syncConcordanceCollocationStopwordsToggle,
} from "./concordance/collocations";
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
  renderConcordance,
  runConcordanceSearch,
} from "./concordance/shared";

interface OverviewMetricRow {
  label: string;
  value: string;
  share?: string;
  title?: string;
  glossaryId?: OverviewGlossaryId;
  labelSuffix?: string;
  description?: string;
}

/** The elements that scroll in each view. Words and Search share the scroll of Analyse. */
const VIEW_SCROLLERS: Record<ViewId, HTMLElement[]> = {
  prepare: [],
  corpus: [dom.corpusView],
  words: [dom.analyseWorkbench, dom.frequencyTableWrap],
  search: [dom.analyseWorkbench],
};

const viewScrollPositions = new Map<ViewId, number[]>();
let corpusScreen: CorpusScreen | null = null;
let overviewGlossaryControlId = 0;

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

function formatPercent(value: number, fractionDigits = 1): string {
  return `${formatFixedNumber(value * 100, fractionDigits)}%`;
}

function formatOptionalFixed(value: number | null, fractionDigits: number): string {
  return value === null ? "unavailable" : formatFixedNumber(value, fractionDigits);
}

function formatOptionalPercent(value: number | null, fractionDigits = 1): string {
  return value === null ? "unavailable" : formatPercent(value, fractionDigits);
}

function formatRankRange(start: number | null, end: number | null): string {
  return start === null || end === null
    ? "unavailable"
    : `${formatNumber(start)}-${formatNumber(end)}`;
}

function formatDocumentMetricSummary(
  median: number,
  minimum: number | null,
  maximum: number | null,
  documentsUsed: number,
  documentsExcluded: number,
  fractionDigits: number,
): string {
  const range = minimum === null || maximum === null
    ? ""
    : `; range ${formatFixedNumber(minimum, fractionDigits)}–${formatFixedNumber(maximum, fractionDigits)}`;
  const used = `${formatNumber(documentsUsed)} document${documentsUsed === 1 ? "" : "s"} used`;
  const excluded = documentsExcluded > 0
    ? `; ${formatNumber(documentsExcluded)} excluded`
    : "";
  return `median ${formatFixedNumber(median, fractionDigits)}${range}; ${used}${excluded}`;
}

function formatCountWithShare(count: number, share: number | null): string {
  return share === null
    ? formatNumber(count)
    : `${formatNumber(count)} (${formatPercent(share)})`;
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

function createOverviewPanel(titleText: string): HTMLElement {
  const panel = document.createElement("section");
  panel.className = "analysis-panel cw-panel cw-panel--analysis";

  const title = document.createElement("h3");
  title.textContent = titleText;
  panel.appendChild(title);

  return panel;
}

function appendGlossarySection(panel: HTMLElement, titleText: string, body: HTMLElement): void {
  const section = document.createElement("section");
  section.className = "analysis-glossary-section";

  const title = document.createElement("h4");
  title.textContent = titleText;
  section.append(title, body);
  panel.appendChild(section);
}

function createGlossaryParagraph(text: string): HTMLParagraphElement {
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  return paragraph;
}

function createGlossarySymbol(source: string): HTMLSpanElement {
  const symbol = document.createElement("span");
  symbol.className = "analysis-glossary-symbol-math";
  try {
    katex.render(source, symbol, {
      displayMode: false,
      output: "htmlAndMathml",
      throwOnError: false,
    });
  } catch {
    symbol.textContent = source;
  }
  return symbol;
}

function createGlossarySymbolsList(symbols: OverviewGlossaryEntry["symbols"]): HTMLDListElement {
  const list = document.createElement("dl");
  list.className = "analysis-glossary-symbols";

  for (const symbol of symbols ?? []) {
    const row = document.createElement("div");
    row.className = "analysis-glossary-symbol-row";

    const term = document.createElement("dt");
    term.appendChild(createGlossarySymbol(symbol.sym));

    const definition = document.createElement("dd");
    definition.textContent = symbol.def;

    row.append(term, definition);
    list.appendChild(row);
  }

  return list;
}

function createGlossaryLimitationsList(limitations: string[]): HTMLUListElement {
  const list = document.createElement("ul");
  list.className = "analysis-glossary-limitations";

  for (const limitation of limitations) {
    const item = document.createElement("li");
    item.textContent = limitation;
    list.appendChild(item);
  }

  return list;
}

function createGlossaryExample(example: string): HTMLDetailsElement {
  const disclosure = document.createElement("details");
  disclosure.className = "analysis-glossary-example";

  const summary = document.createElement("summary");
  summary.textContent = "Worked example";

  disclosure.append(summary, createGlossaryParagraph(example));
  return disclosure;
}

function createOverviewDisclosureButton(labelText: string, panelId: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "analysis-glossary-term";
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", panelId);

  const label = document.createElement("span");
  label.textContent = labelText;
  const caret = document.createElement("span");
  caret.className = "analysis-glossary-caret";
  caret.setAttribute("aria-hidden", "true");
  caret.textContent = "›";
  button.append(label, caret);

  return button;
}

function createGlossaryDisclosure(
  glossaryId: OverviewGlossaryId,
  onToggle?: (expanded: boolean) => void,
  labelText: string = overviewGlossary[glossaryId].label,
): { button: HTMLButtonElement; panel: HTMLDivElement } {
  const entry: OverviewGlossaryEntry = overviewGlossary[glossaryId];
  const panelId = `overview-glossary-${entry.id}-${++overviewGlossaryControlId}`;

  const button = createOverviewDisclosureButton(labelText, panelId);

  const panel = document.createElement("div");
  panel.id = panelId;
  panel.className = "analysis-glossary-detail";
  panel.hidden = true;

  appendGlossaryEntryContent(panel, entry);

  button.addEventListener("click", () => {
    const expanded = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", String(expanded));
    panel.hidden = !expanded;
    onToggle?.(expanded);
  });

  return { button, panel };
}

function appendGlossaryEntryContent(panel: HTMLElement, entry: OverviewGlossaryEntry): void {
  const explanation = document.createElement("p");
  explanation.textContent = entry.explanation;
  panel.appendChild(explanation);

  if (entry.detail) {
    panel.appendChild(createGlossaryParagraph(entry.detail));
  }

  const formula = document.createElement("div");
  formula.className = "analysis-glossary-formula";
  katex.render(entry.latex, formula, {
    displayMode: true,
    output: "htmlAndMathml",
    throwOnError: false,
  });
  panel.appendChild(formula);

  if (entry.symbols?.length) {
    appendGlossarySection(panel, "Where", createGlossarySymbolsList(entry.symbols));
  }

  if (entry.interpretation) {
    appendGlossarySection(panel, "How to read it", createGlossaryParagraph(entry.interpretation));
  }

  if (entry.limitations?.length) {
    appendGlossarySection(panel, "Limitations", createGlossaryLimitationsList(entry.limitations));
  }

  if (entry.example) {
    panel.appendChild(createGlossaryExample(entry.example));
  }
}

function createFigureExplanation(...glossaryIds: OverviewGlossaryId[]): HTMLElement {
  const explanation = document.createElement("div");
  explanation.className = "cw-overview-figure-teaching";
  for (const glossaryId of glossaryIds) {
    const entry = overviewGlossary[glossaryId];
    const disclosure = createGlossaryDisclosure(
      glossaryId,
      undefined,
      `Explain ${entry.label}`,
    );
    explanation.append(disclosure.button, disclosure.panel);
  }
  return explanation;
}

function createMetricTable(rows: OverviewMetricRow[], className = ""): HTMLTableElement {
  const table = document.createElement("table");
  const hasShareColumn = rows.some((row) => Boolean(row.share));
  table.className = [
    "analysis-metric-table",
    hasShareColumn ? "has-share-column" : "has-no-share-column",
    className,
  ].filter(Boolean).join(" ");

  const body = document.createElement("tbody");
  for (const row of rows) {
    const item = document.createElement("tr");
    if (row.title) {
      item.title = row.title;
    }

    const label = document.createElement("th");
    label.scope = "row";

    let glossaryPanel: HTMLDivElement | null = null;
    let glossaryRow: HTMLTableRowElement | null = null;
    if (row.glossaryId) {
      glossaryRow = document.createElement("tr");
      glossaryRow.className = "analysis-glossary-row";
      glossaryRow.hidden = true;
      const disclosure = createGlossaryDisclosure(row.glossaryId, (expanded) => {
        if (glossaryRow) glossaryRow.hidden = !expanded;
      }, row.label);
      glossaryPanel = disclosure.panel;
      label.appendChild(disclosure.button);
    } else {
      const labelText = document.createElement("span");
      labelText.textContent = row.label;
      label.appendChild(labelText);
    }
    if (row.labelSuffix) {
      const suffix = document.createElement("span");
      suffix.className = "analysis-glossary-label-suffix";
      suffix.textContent = ` ${row.labelSuffix}`;
      label.appendChild(suffix);
    }
    if (row.description) {
      const description = document.createElement("span");
      description.className = "analysis-metric-description";
      description.textContent = row.description;
      label.appendChild(description);
    }

    const value = document.createElement("td");
    value.className = "numeric analysis-metric-value";
    const valueText = document.createElement("span");
    valueText.textContent = row.value;
    value.appendChild(valueText);

    const share = document.createElement("td");
    share.className = "numeric analysis-metric-share";
    if (row.share) {
      share.textContent = row.share;
    } else {
      share.setAttribute("aria-hidden", "true");
    }

    item.append(label, value, share);
    body.appendChild(item);
    if (glossaryPanel && glossaryRow) {
      const detailCell = document.createElement("td");
      detailCell.colSpan = hasShareColumn ? 3 : 2;
      detailCell.appendChild(glossaryPanel);
      glossaryRow.appendChild(detailCell);
      body.appendChild(glossaryRow);
    }
  }

  table.appendChild(body);
  return table;
}

function findingLabel(finding: CorpusOverviewFinding): string {
  switch (finding.key) {
    case "balance": return "Document-size concentration";
    case "extractionQuality": return "Extraction quality";
    case "lexicalSpectrum": return "Lexical spectrum";
    case "dispersion": return "Dispersion";
  }
}

function appendPanelReading(panel: HTMLElement, text: string): void {
  const reading = document.createElement("p");
  reading.className = "analysis-panel-note";
  reading.textContent = text;
  panel.appendChild(reading);
}

function countWithInlineShareRow(
  label: string,
  count: number,
  share: number | null,
): OverviewMetricRow {
  return {
    label,
    value: formatCountWithShare(count, share),
  };
}

function renderCorpusReading(corpus: AnalysisCorpus): HTMLElement {
  const panel = createOverviewPanel("Reading of this corpus");
  panel.classList.add("analysis-reading-panel");
  appendPanelReading(panel, "These counts describe the prepared sample. They do not grade corpus quality, design balance or representativeness.");
  const list = document.createElement("ul");
  list.className = "analysis-reading-findings";
  for (const finding of corpus.reading.findings) {
    const item = document.createElement("li");
    item.className = "analysis-reading-finding";
    const body = document.createElement("div");
    body.className = "analysis-reading-finding-body";
    const label = document.createElement("strong");
    label.textContent = `${findingLabel(finding)}. `;
    const text = document.createElement("span");
    text.className = "analysis-reading-finding-text";
    text.textContent = finding.text;
    body.append(label, text);
    item.appendChild(body);
    list.appendChild(item);
  }
  panel.appendChild(list);
  return panel;
}

function renderAnalysisPopulation(corpus: AnalysisCorpus): HTMLElement {
  const panel = createOverviewPanel("Analysis population");
  const population = corpus.population;
  const rows: OverviewMetricRow[] = [
    { label: "Tokens", value: formatNumber(corpus.totals.tokens) },
    { label: "Types", value: formatNumber(corpus.totals.types) },
    { label: "Documents", value: formatNumber(corpus.totals.documents) },
  ];

  if (population.sourcesInProject !== null) {
    rows.push({ label: "Sources in project", value: formatNumber(population.sourcesInProject) });
  }
  rows.push({ label: "Included in analysis", value: formatNumber(population.includedInAnalysis) });
  rows.push({
    label: "Processed text used",
    value: formatNumber(population.processedUsed),
  });
  rows.push(
    {
      label: "Using source-text fallback",
      value: formatNumber(population.usingSourceTextFallback),
    },
    { label: "Empty or failed extraction", value: formatNumber(population.emptyOrFailed) },
  );
  if (population.sourcesWithWarnings !== null) {
    rows.push({
      label: "Sources with warnings",
      value: formatNumber(population.sourcesWithWarnings),
    });
  }
  rows.push({
    label: "Input to analysis",
    value: population.inputSource,
  });

  panel.appendChild(createMetricTable(rows));
  const universe = document.createElement("p");
  universe.className = "analysis-panel-note";
  universe.textContent = "Universe: all analysis types – independent of Frequency list filters.";
  panel.appendChild(universe);
  appendPanelReading(panel, population.reading);
  return panel;
}

function renderDocumentLengthDistribution(corpus: AnalysisCorpus): HTMLElement {
  const distribution = document.createElement("div");
  distribution.className = "document-length-distribution";

  const title = document.createElement("h4");
  title.textContent = corpus.documentsTruncated
    ? "Largest document contributors"
    : "Document length distribution";
  distribution.appendChild(title);

  if (corpus.documents.length === 0) {
    const empty = document.createElement("p");
    empty.className = "analysis-empty-state";
    empty.textContent = "No documents in the surface analysis.";
    distribution.appendChild(empty);
    return distribution;
  }

  if (corpus.documentsTruncated) {
    const header = document.createElement("div");
    header.className = "document-length-header";
    header.setAttribute("aria-hidden", "true");

    const documentLabel = document.createElement("span");
    documentLabel.className = "document-length-name";
    documentLabel.textContent = "Document";

    const shareOfTokensLabel = document.createElement("span");
    shareOfTokensLabel.className = "document-length-track";
    shareOfTokensLabel.textContent = "Share of tokens";

    const tokensLabel = document.createElement("span");
    tokensLabel.className = "document-length-count";
    tokensLabel.textContent = "Tokens";

    const percentLabel = document.createElement("span");
    percentLabel.className = "document-length-share";
    percentLabel.textContent = "%";

    header.append(documentLabel, shareOfTokensLabel, tokensLabel, percentLabel);
    distribution.appendChild(header);
  }

  for (const documentRecord of corpus.documents) {
    const row = document.createElement("div");
    row.className = "document-length-row";
    row.title = documentRecord.name;

    const name = document.createElement("span");
    name.className = "document-length-name";
    name.textContent = documentRecord.name;

    const track = document.createElement("span");
    track.className = "document-length-track";

    const fill = document.createElement("span");
    fill.className = "document-length-fill";
    const barWidth = (documentRecord.relativeLength ?? 0) * 100;
    fill.style.setProperty("--bar-width", `${barWidth}%`);
    track.appendChild(fill);

    const tokenCount = document.createElement("span");
    tokenCount.className = "numeric document-length-count";
    tokenCount.textContent = formatNumber(documentRecord.tokens);

    const share = document.createElement("span");
    share.className = "numeric document-length-share";
    share.textContent = documentRecord.share === null ? "" : formatPercent(documentRecord.share);

    row.append(name, track, tokenCount, share);
    distribution.appendChild(row);
  }

  if (corpus.documentsTruncated) {
    const summary = document.createElement("p");
    summary.className = "analysis-panel-note";
    const median = corpus.balance.medianTokens === null
      ? ""
      : ` Median length: ${formatNumber(corpus.balance.medianTokens)} tokens.`;
    const range = corpus.balance.minimumTokens === null || corpus.balance.maximumTokens === null
      ? ""
      : ` Range: ${formatNumber(corpus.balance.minimumTokens)}–${formatNumber(corpus.balance.maximumTokens)} tokens.`;
    summary.textContent =
      `Showing ${formatNumber(corpus.documents.length)} largest contributors; ${formatNumber(corpus.balance.remainingDocuments)} documents are summarised rather than rendered.${median}${range}`;
    distribution.appendChild(summary);
  }

  return distribution;
}

function renderLengthHistogramFigure(corpus: AnalysisCorpus): HTMLElement | null {
  if (corpus.totals.documents === 0) return null;
  return renderDistributionDiagnosticFigure(corpus, "documentLength");
}

interface DistributionFigureControls extends FigureControlState {
  view: "histogram" | "ecdf" | "qq";
  histogramRule: "auto" | "manual";
  manualBins: number;
  xScale: "linear" | "log";
}

function renderDistributionDiagnosticFigure(
  corpus: AnalysisCorpus,
  metric: OverviewDistributionMetric,
): HTMLElement {
  const isLength = metric === "documentLength";
  const id = isLength ? "overview-length-histogram" : "overview-mattr-distribution";
  const initial: DistributionFigureControls = {
    view: "histogram",
    histogramRule: "auto",
    manualBins: 24,
    xScale: isLength ? "log" : "linear",
  };
  const controller = new OverviewFigureController<DistributionFigureControls>({
    initialControls: initial,
    policy: FIGURE_INTERACTION_POLICIES[id],
    exportMetadata: (controls) => [distributionActiveState(metric, controls, result)],
  });
  const evidenceController = new OverviewFigureController({
    initialControls: { offset: 0 },
  });
  let result: OverviewDistributionResult | null = null;
  let figure: HTMLElement | null = null;
  let manualTimer: number | null = null;
  let selectedInterval: { key: string; lower: number; upper: number; upperInclusive: boolean } | null = null;

  const controls = document.createElement("div");
  controls.className = "cw-overview-distribution-controls";
  const viewControl = createOverviewSegmentedControl(
    "View",
    [
      { value: "histogram", label: "Histogram" },
      { value: "ecdf", label: "ECDF" },
      { value: "qq", label: "Q–Q" },
    ],
    initial.view,
    (view) => {
      controller.updateControls({ view });
      syncControls();
      refreshFigure();
    },
  );
  const binsControl = createOverviewSegmentedControl(
    "Binning",
    [
      { value: "auto", label: "Automatic" },
      { value: "manual", label: "Custom" },
    ],
    initial.histogramRule,
    (histogramRule) => {
      controller.updateControls({ histogramRule });
      syncControls();
      void requestDistribution();
    },
  );
  const manualControl = createOverviewRangeControl("Bins", {
    minimum: 8,
    maximum: 100,
    step: 1,
    initialValue: initial.manualBins,
    onInput: (manualBins) => {
      controller.updateControls({ manualBins });
      if (manualTimer !== null) window.clearTimeout(manualTimer);
      manualTimer = window.setTimeout(() => void requestDistribution(), 180);
    },
    onChange: (manualBins) => {
      controller.updateControls({ manualBins });
      if (manualTimer !== null) window.clearTimeout(manualTimer);
      void requestDistribution();
    },
  });
  const scaleControl = createOverviewSegmentedControl(
    "Scale",
    [{ value: "log", label: "Logarithmic" }, { value: "linear", label: "Linear" }],
    initial.xScale,
    (xScale) => {
      controller.updateControls({ xScale });
      void requestDistribution();
    },
  );
  controls.append(viewControl, binsControl, manualControl, ...(isLength ? [scaleControl] : []));

  const evidence = createDistributionEvidenceSection();

  function syncControls(): void {
    const state = controller.controls;
    binsControl.hidden = state.view !== "histogram";
    manualControl.hidden = state.view !== "histogram" || state.histogramRule !== "manual";
    scaleControl.hidden = !isLength || state.view === "qq";
  }

  function renderSvg(): SVGSVGElement {
    if (!result) {
      const message = controller.error
        ? `Distribution unavailable: ${controller.error}`
        : "Loading exact distribution diagnostics…";
      return renderFigureStatusSvg(id, message);
    }
    return renderDistributionDiagnosticSvg(id, buildDistributionDiagnosticGeometry({
      result,
      metric,
      view: controller.controls.view,
      yMode: "share",
      qqReference: isLength ? "lognormal" : "normal",
      labelsMode: "extremes",
      mattrWindow: corpus.lexicalSpectrum.mattrWindow,
      pinnedKeys: controller.pins,
    }));
  }

  function refreshFigure(): void {
    if (!figure) return;
    replaceFigureSvg(figure, renderSvg(), {
      captionStats: distributionCaptionStats(metric, result, corpus),
      captionReading: distributionReading(metric, controller.controls.view),
    });
  }

  async function requestDistribution(): Promise<void> {
    result = null;
    refreshFigure();
    const state = controller.controls;
    const applied = await controller.loadLatest(
      () => queryOverviewDistribution({
        metric,
        histogramRule: state.histogramRule,
        manualBinCount: state.manualBins,
        xScale: isLength ? state.xScale : "linear",
        qqReference: isLength ? "lognormal" : "normal",
        maximumReturnedPointCount: 800,
      }, effectiveCleaningConfig()),
      (next) => { result = next; },
    );
    if (applied) refreshFigure();
  }

  async function loadEvidence(offset: number): Promise<void> {
    if (!selectedInterval) return;
    evidence.hidden = false;
    evidence.dataset.loading = "true";
    renderEvidenceMessage(evidence, "Loading matching documents…");
    const interval = selectedInterval;
    const applied = await evidenceController.loadLatest(
      () => queryOverviewDistributionEvidence({
        metric,
        lowerBound: interval.lower,
        upperBound: interval.upper,
        lowerInclusive: true,
        upperInclusive: interval.upperInclusive,
        descending: false,
        offset,
        limit: 25,
      }, effectiveCleaningConfig()),
      (page) => renderDistributionEvidencePage(evidence, page, metric, loadEvidence),
    );
    if (applied) delete evidence.dataset.loading;
  }

  function handlePin(key: string, pinned: boolean): void {
    if (!result) return;
    if (!pinned && selectedInterval?.key === key) {
      selectedInterval = null;
      evidence.hidden = true;
      evidenceController.invalidatePendingLoad();
      return;
    }
    if (!pinned) return;
    if (key.startsWith("distribution-witness:")) {
      const documentId = Number(key.split(":")[1]);
      const witness = [...result.lowWitnesses, ...result.highWitnesses]
        .find((candidate) => candidate.documentId === documentId);
      if (!witness) return;
      selectedInterval = {
        key,
        lower: witness.metricValue,
        upper: witness.metricValue,
        upperInclusive: true,
      };
      void loadEvidence(0);
      return;
    }
    if (!key.startsWith("distribution-bin:")) return;
    const index = Number(key.split(":")[1]);
    const bin = result.histogramBins[index];
    if (!bin) return;
    selectedInterval = {
      key,
      lower: bin.lowerBound,
      upper: bin.upperBound,
      upperInclusive: index + 1 === result.histogramBins.length,
    };
    void loadEvidence(0);
  }

  syncControls();
  figure = createOverviewFigure({
    id,
    title: isLength ? "Document-length distribution" : "MATTR distribution",
    subtitle: isLength
      ? "How unevenly is the corpus divided among documents?"
      : "How much does lexical diversity vary between documents?",
    controls,
    controller,
    onPinChange: handlePin,
    onClearPins: () => {
      selectedInterval = null;
      evidence.hidden = true;
      evidenceController.invalidatePendingLoad();
    },
    captionStats: distributionCaptionStats(metric, result, corpus),
    captionReading: distributionReading(metric, controller.controls.view),
    explanation: createFigureExplanation(
      ...(isLength ? ["distributionDiagnostics" as const] : ["mattr" as const, "distributionDiagnostics" as const]),
    ),
    renderSvg,
  });
  figure.appendChild(evidence);
  void requestDistribution();
  return figure;
}

function distributionActiveState(
  metric: OverviewDistributionMetric,
  controls: DistributionFigureControls,
  result: OverviewDistributionResult | null,
): string {
  if (controls.view === "qq") {
    return `Q–Q diagnostic · ${metric === "documentLength" ? "lognormal" : "normal"} reference`;
  }
  if (controls.view === "ecdf") {
    const scale = metric === "documentLength" ? controls.xScale : "linear";
    return `ECDF · ${scale} scale${result?.ecdfCompressed ? " · deterministically compressed" : ""}`;
  }
  const rule = result?.effectiveRule ?? controls.histogramRule;
  const bins = result?.effectiveBinCount ?? controls.manualBins;
  const scale = metric === "documentLength" ? controls.xScale : "linear";
  return `Histogram · ${histogramRuleLabel(rule)} · ${formatNumber(bins)} bins · ${scale} scale · share of documents`;
}

function distributionCaptionStats(
  metric: OverviewDistributionMetric,
  result: OverviewDistributionResult | null,
  corpus: AnalysisCorpus,
): string {
  const population = result?.population ?? (metric === "mattr"
    ? corpus.lexicalSpectrum.mattrDocsUsed
    : corpus.totals.documents);
  const identity = metric === "mattr"
    ? `Document MATTR · window ${formatNumber(corpus.lexicalSpectrum.mattrWindow)} · ${formatNumber(population)} eligible documents`
    : `${formatNumber(population)} documents`;
  return identity;
}

function distributionReading(
  metric: OverviewDistributionMetric,
  view: DistributionFigureControls["view"],
): string {
  if (metric === "documentLength" && view === "qq") {
    return "A near-straight lognormal Q–Q pattern means log document lengths resemble a normal reference. It does not mean raw lengths are normal or that the corpus is balanced.";
  }
  if (metric === "mattr" && view === "qq") {
    return "The normal reference is a diagnostic comparison, not an assumption that bounded MATTR values ought to follow a normal distribution.";
  }
  if (view === "ecdf") {
    return "Read any point as the share of eligible documents at or below that value. Deterministic compression preserves exact cumulative counts at retained checkpoints.";
  }
  return metric === "documentLength"
    ? "True numeric bin widths show the complete document population; the selected bin rule and x scale affect appearance, so read the median and IQR alongside the bars."
    : "MATTR compares lexical variety within equal 100-token windows. Higher is not automatically better, and documents shorter than the window remain visible in the eligibility strip.";
}

function histogramRuleLabel(rule: string): string {
  switch (rule) {
    case "auto": return "automatic bins";
    case "manual": return "custom bins";
    case "sturges": return "Sturges";
    case "scott": return "Scott";
    case "freedmanDiaconis": return "Freedman–Diaconis";
    default: return rule;
  }
}

function createDistributionEvidenceSection(): HTMLElement {
  const section = document.createElement("section");
  section.className = "cw-overview-distribution-evidence";
  section.hidden = true;
  section.setAttribute("aria-live", "polite");
  return section;
}

function renderEvidenceMessage(section: HTMLElement, message: string): void {
  const heading = document.createElement("h5");
  heading.textContent = "Documents in the selected interval";
  const status = document.createElement("p");
  status.textContent = message;
  section.replaceChildren(heading, status);
}

function renderDistributionEvidencePage(
  section: HTMLElement,
  page: OverviewDistributionEvidencePage,
  metric: OverviewDistributionMetric,
  loadPage: (offset: number) => Promise<void>,
): void {
  const heading = document.createElement("h5");
  heading.textContent = `${formatNumber(page.totalMatchingDocuments)} matching documents`;
  const list = document.createElement("ul");
  list.className = "cw-overview-evidence-list";
  for (const item of page.items) {
    const row = document.createElement("li");
    row.className = "cw-overview-evidence-row";
    const name = document.createElement("strong");
    name.textContent = item.documentName;
    name.title = item.relativePath;
    const tokens = document.createElement("span");
    tokens.textContent = `${formatNumber(Number(item.tokenCount))} tokens`;
    const value = document.createElement("span");
    value.textContent = metric === "mattr"
      ? `MATTR ${formatFixedNumber(item.metricValue, 3)}`
      : `${formatNumber(item.metricValue)} tokens`;
    row.append(name, tokens, value);
    list.appendChild(row);
  }
  const pagination = document.createElement("div");
  pagination.className = "cw-overview-evidence-pagination";
  const previous = document.createElement("button");
  previous.type = "button";
  previous.className = "cw-overview-figure-action";
  previous.textContent = "Previous";
  previous.disabled = page.offset === 0;
  previous.addEventListener("click", () => void loadPage(Math.max(0, page.offset - page.limit)));
  const next = document.createElement("button");
  next.type = "button";
  next.className = "cw-overview-figure-action";
  next.textContent = "Next";
  next.disabled = page.offset + page.items.length >= page.totalMatchingDocuments;
  next.addEventListener("click", () => void loadPage(page.offset + page.limit));
  pagination.append(previous, next);
  section.replaceChildren(heading, list, pagination);
}

function renderRankFrequencyFigure(corpus: AnalysisCorpus): HTMLElement {
  const rank = corpus.rankFrequency;
  interface RankControls extends FigureControlState {
    view: "curve" | "trend" | "residuals";
  }
  const controller = new OverviewFigureController<RankControls>({
    initialControls: { view: "curve" },
    policy: FIGURE_INTERACTION_POLICIES["overview-rank-frequency"],
    exportMetadata: (controls) => [
      controls.view !== "residuals"
        ? `Empirical curve${controls.view === "trend" ? " with optional log–log trend" : ""} · frequency per million · eligible ranks ${formatRankRange(rank.fittedRankStart, rank.fittedRankEnd)}`
        : `Residuals · log observed minus log fitted · Log–log trend over ranks ${formatRankRange(rank.fittedRankStart, rank.fittedRankEnd)}`,
    ],
  });
  let figure: HTMLElement | null = null;
  const figureStats = () => `Optional log–log trend · slope ${formatOptionalFixed(rank.zipfExponent === null ? null : -rank.zipfExponent, 3)} · R² ${(rank.rSquared === null ? "N/A" : formatFixedNumber(rank.rSquared, 3))} · eligible ranks ${formatRankRange(rank.fittedRankStart, rank.fittedRankEnd)}`;
  const renderSvg = () => renderRankFrequencySvg(
    "overview-rank-frequency",
    buildRankFrequencyGeometry({
      points: rank.points.map((point) => ({
        rank: point.rank,
        token: point.token ?? undefined,
        frequency: point.frequency,
        ratePerMillion: point.ratePerMillion,
      })),
      yMode: "rate",
      totalTokens: corpus.totals.tokens,
      zipfExponent: rank.zipfExponent,
      zipfCoefficient: rank.zipfCoefficient,
      fittedRankStart: rank.fittedRankStart,
      fittedRankEnd: rank.fittedRankEnd,
      view: controller.controls.view === "residuals" ? "residuals" : "curve",
      fitVisible: controller.controls.view === "trend",
      labelsMode: "examples",
    }),
    controller.controls.view === "residuals"
      ? "Log observed − log fitted frequency"
      : "Frequency per million (log scale)",
  );
  const controls = document.createElement("div");
  const viewControl = createOverviewSegmentedControl(
    "View",
    rank.zipfExponent === null || rank.zipfCoefficient === null
      ? [{ value: "curve", label: "Curve" }]
      : [{ value: "curve", label: "Curve" }, { value: "trend", label: "Curve with trend" }, { value: "residuals", label: "Residuals" }],
    "curve",
    (view) => {
      controller.updateControls({ view });
      if (figure) replaceFigureSvg(figure, renderSvg());
    },
  );
  controls.append(viewControl);
  figure = createOverviewFigure({
    id: "overview-rank-frequency",
    title: "Rank-frequency",
    subtitle: "How quickly does frequency fall as vocabulary rank increases?",
    controls,
    controller,
    captionStats: figureStats(),
    captionReading: "Curve view shows the empirical distribution by default. Both axes are logarithmic. Curve with trend adds unweighted natural-log OLS over ranks 4 onward with frequency greater than one. These exclusions have no documented statistical justification. The slope and R² describe that interval; R² is N/A for effectively constant log frequency. Per-million scaling does not change slope or R². This is not a power-law goodness-of-fit test.",
    explanation: createFigureExplanation("zipfFit"),
    renderSvg,
  });
  return figure;
}

function renderMattrDistributionFigure(corpus: AnalysisCorpus): HTMLElement {
  return renderDistributionDiagnosticFigure(corpus, "mattr");
}

function renderCoverageFigure(corpus: AnalysisCorpus): HTMLElement {
  const concentration = corpus.frequencyConcentration;
  interface CoverageControls extends FigureControlState {
    target: "0.5" | "0.8" | "0.9" | "0.95";
  }
  const controller = new OverviewFigureController<CoverageControls>({
    initialControls: { target: "0.5" },
    policy: FIGURE_INTERACTION_POLICIES["overview-cumulative-coverage"],
    exportMetadata: (controls) => [
      `Cumulative token coverage · ${formatPercent(Number(controls.target), 0)} target`,
    ],
  });
  let figure: HTMLElement | null = null;
  const targetCrossing = () => concentration.exactTargetCrossings.find(
    (crossing) => Math.abs(crossing.targetShare - Number(controller.controls.target)) < 1e-9,
  ) ?? null;
  const tenTypes = concentration.top10Coverage === null
    ? "Ten-type coverage is unavailable"
    : `Ten types carry ${formatPercent(concentration.top10Coverage)} of every token`;
  const renderSvg = () => renderCoverageSvg(
    "overview-cumulative-coverage",
    buildCoverageGeometry({
      points: concentration.cumulativeCoverage,
      milestones: [
        { k: 10, share: concentration.top10Coverage },
        { k: 100, share: concentration.top100Coverage },
        { k: 1_000, share: concentration.top1000Coverage },
        { k: 10_000, share: concentration.top10000Coverage },
      ],
      totalTypes: corpus.totals.types,
      xMode: "topK",
      targetShare: Number(controller.controls.target),
      targetCrossing: targetCrossing()
        ? { k: targetCrossing()!.firstRank, share: targetCrossing()!.actualCumulativeShare }
        : null,
      labelsMode: "milestones",
      bandShares: deriveCoverageBandShares({
        totalTypes: corpus.totals.types,
        cumulative: [
          { k: 10, share: concentration.top10Coverage },
          { k: 100, share: concentration.top100Coverage },
          { k: 1_000, share: concentration.top1000Coverage },
          { k: 10_000, share: concentration.top10000Coverage },
        ],
      }),
      pinnedKeys: controller.pins,
    }),
  );
  const controls = document.createElement("div");
  controls.append(
    createOverviewSegmentedControl(
      "Coverage target",
      [
        { value: "0.5", label: "50%" },
        { value: "0.8", label: "80%" },
        { value: "0.9", label: "90%" },
        { value: "0.95", label: "95%" },
      ],
      "0.5",
      (target) => {
        controller.updateControls({ target });
        if (figure) replaceFigureSvg(figure, renderSvg());
      },
    ),
  );
  figure = createOverviewFigure({
    id: "overview-cumulative-coverage",
    title: "Cumulative coverage",
    subtitle: "How much token mass is carried by the most frequent vocabulary?",
    controls,
    controller,
    captionStats: `top 10 ${formatOptionalPercent(concentration.top10Coverage)} · top 100 ${formatOptionalPercent(concentration.top100Coverage)} · top 1,000 ${formatOptionalPercent(concentration.top1000Coverage)} · top 10,000 ${formatOptionalPercent(concentration.top10000Coverage)}`,
    captionReading: `${tenTypes}. The curve is cumulative: a steep head indicates concentration of token mass, not semantic completeness; function words often dominate the head.`,
    explanation: createFigureExplanation("topNCoverage"),
    renderSvg,
  });
  return figure;
}

function renderDispersionPlaneFigure(corpus: AnalysisCorpus): HTMLElement | null {
  const plane = corpus.dispersion.plane;
  if (plane === null) return null;
  const controller = new OverviewFigureController({
    initialControls: {},
    policy: FIGURE_INTERACTION_POLICIES["overview-dispersion-plane"],
    exportMetadata: () => ["Raw frequency against Gries's DP · logarithmic density"],
  });
  let figure: HTMLElement | null = null;
  const renderSvg = () => renderDispersionPlaneSvg(
    "overview-dispersion-plane",
    buildDispersionPlaneGeometry({
      plane,
      totalTypes: corpus.totals.types,
      totalTokens: corpus.totals.tokens,
      frequencyMode: "raw",
      densityMode: "log",
      examplesMode: "labelled",
      marginalsVisible: true,
      thresholdsVisible: false,
      pinnedKeys: controller.pins,
    }),
  );
  figure = createOverviewFigure({
    id: "overview-dispersion-plane",
    title: "Dispersion plane",
    subtitle: "Which types are frequent, and which are evenly distributed across documents?",
    controller,
    layoutFamily: "plane",
    captionStats: formatDispersionPlaneStats(
      corpus.totals.types,
      plane.xBins,
      plane.yBins,
    ),
    captionReading: "Density colour represents the number of types in each frequency–DP region. Witnesses are deliberately selected examples, not a random sample. Lower DP indicates more even distribution; higher DP indicates concentration. Log density changes visual contrast, not counts. No frequency or DP cut-off partitions the default display into categories.",
    explanation: createFigureExplanation("dispersionPlaneDensity", "griesDp"),
    renderSvg,
  });
  return figure;
}

/** Counts that the old overview showed in its tables and the Corpus screen does not show. */
function renderUnplacedCounts(corpus: AnalysisCorpus): HTMLElement {
  const { extractionQuality: quality, lexicalSpectrum: spectrum } = corpus;
  const rows: OverviewMetricRow[] = [{
    ...countWithInlineShareRow("Word-like types", quality.wordLikeCount, quality.wordLikeShare),
    description: "Counted as word-like when it contains at least one letter.",
  }];
  if (spectrum.mattrMedian !== null) {
    rows.push({
      label: "MATTR",
      labelSuffix: `(window ${formatNumber(spectrum.mattrWindow)})`,
      value: formatDocumentMetricSummary(
        spectrum.mattrMedian, spectrum.mattrMin, spectrum.mattrMax,
        spectrum.mattrDocsUsed, spectrum.mattrDocsExcluded, 3,
      ),
      description: "median across eligible documents",
    });
  }
  if (spectrum.mtldMedian !== null) {
    rows.push({
      label: "MTLD",
      value: formatDocumentMetricSummary(
        spectrum.mtldMedian, spectrum.mtldMin, spectrum.mtldMax,
        spectrum.mtldDocsUsed, spectrum.mtldDocsExcluded, 2,
      ),
      glossaryId: "mtld",
      description: "median across eligible documents",
    });
  }
  return createMetricTable(rows);
}

/** The sentences of the core about each part, and the note on sources without metadata. */
function renderUnplacedReadings(corpus: AnalysisCorpus): HTMLElement {
  const panel = createOverviewPanel("Readings");
  for (const part of [
    corpus.balance, corpus.extractionQuality, corpus.lexicalSpectrum, corpus.frequencyConcentration,
    corpus.rankFrequency, corpus.vocabularyGrowth, corpus.dispersion,
  ]) {
    appendPanelReading(panel, part.reading);
  }
  if (!corpus.build.metadataAttached) {
    appendPanelReading(
      panel,
      "No metadata attached to sources. Corpus composition is assessed from file-level diagnostics only – genre, register, author and date cannot be reported, and no representativeness or domain claim is made.",
    );
  }
  return panel;
}

/**
 * What the old overview offered and the Corpus screen does not. Nothing shows it at present: it is
 * kept, and kept compiling, until each part is given a place or removed.
 */
export function renderUnplacedOverview(corpus: AnalysisCorpus): HTMLElement[] {
  return [
    renderCorpusReading(corpus),
    renderAnalysisPopulation(corpus),
    renderDocumentLengthDistribution(corpus),
    renderLengthHistogramFigure(corpus),
    renderMattrDistributionFigure(corpus),
    renderUnplacedCounts(corpus),
    renderCoverageFigure(corpus),
    renderRankFrequencyFigure(corpus),
    renderDispersionPlaneFigure(corpus),
    renderUnplacedReadings(corpus),
  ].filter((part) => part !== null);
}

/** Open Search with a word or phrase already searched. */
function searchFor(query: string): void {
  dom.concordanceQueryInput.value = query;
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
    search: searchFor,
    openText,
  });
  corpusScreen.render({
    name: state.activeProject?.name ?? "",
    description: state.activeProject?.description ?? null,
    overview: state.analysisCorpus,
    config: state.analysisConfig,
    stale: analysisIsStale(),
    notice: currentAnalysisNotice()?.message ?? null,
    ...analysisBuildState(),
  });
}

/** Render the view that is open. The others render when opened. */
export function renderAnalyseWorkbench(): void {
  if (state.activeView === "prepare") return;
  if (state.activeView === "corpus") {
    renderCorpusView();
    return;
  }
  renderAnalyseStatus();
  renderAnalysisNotice();
  renderProjectSummary();
  switch (state.activeView) {
    case "words": return renderFrequencyList();
    case "search": return renderConcordance();
  }
}

function showView(view: ViewId): void {
  viewScrollPositions.set(state.activeView, VIEW_SCROLLERS[state.activeView].map((element) => element.scrollTop));
  state.activeView = view;

  const analyseIsActive = view === "words" || view === "search";
  dom.prepareWorkbench.classList.toggle("hidden", view !== "prepare");
  dom.corpusView.classList.toggle("hidden", view !== "corpus");
  dom.analyseWorkbench.classList.toggle("hidden", !analyseIsActive);
  dom.prepareWorkbench.setAttribute("aria-hidden", String(view !== "prepare"));
  dom.corpusView.setAttribute("aria-hidden", String(view !== "corpus"));
  dom.analyseWorkbench.setAttribute("aria-hidden", String(!analyseIsActive));
  dom.frequencySection.classList.toggle("hidden", view !== "words");
  dom.concordanceSection.classList.toggle("hidden", view !== "search");

  const projectOpen = !dom.projectWorkspace.classList.contains("hidden");
  renderViewNavigation(projectOpen ? view : null);
  refreshPrepareCockpit();
  if (view !== "prepare") renderAnalyseWorkbench();

  const positions = viewScrollPositions.get(view) ?? [];
  VIEW_SCROLLERS[view].forEach((element, index) => {
    element.scrollTop = positions[index] ?? 0;
  });
}

/** Return to Prepare with nothing remembered, for a project that has just opened or closed. */
export function resetWorkbench(): void {
  resetAnalysisBuildStateForWorkbench();
  resetFrequencyCorpusState();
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

  void initialiseAnalysisBuildState();
  void initialiseConcordanceState();
}
