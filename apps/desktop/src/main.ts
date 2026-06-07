import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

// Models matching Rust core
interface DocumentRecord {
  source_path: string;
  relative_path: string;
  document_type: string;
  size_bytes: number;
}

interface DocumentTypeCounts {
  text: number;
  html: number;
  docx: number;
  pdf: number;
}

interface CorpusSummary {
  root: string;
  files_discovered: number;
  files_supported: number;
  files_ignored: number;
  total_size_bytes: number;
  document_type_counts: DocumentTypeCounts;
}

interface ScanReport {
  root: string;
  files: DocumentRecord[];
  files_discovered: number;
  files_supported: number;
  files_ignored: number;
  total_size_bytes: number;
  summary: CorpusSummary;
}

interface ExportReport {
  files_exported: number;
  warnings_count: number;
}

interface PreviewWarning {
  source_path?: string;
  relative_path?: string;
  kind: string;
  message: string;
}

interface FilePreview {
  source_path: string;
  relative_path: string;
  document_type: string;
  text: string;
  source_size_bytes: number;
  included_char_count: number;
  truncated: boolean;
  warnings: PreviewWarning[];
}

interface CombinedPreview {
  files: FilePreview[];
  combined_text: string;
  total_files_previewed: number;
  total_characters_included: number;
  warnings: PreviewWarning[];
}

interface ReplacementRule {
  pattern: string;
  replacement: string;
}

interface CleaningConfig {
  join_line_breaks: boolean;
  normalize_irregular_line_breaks: boolean;
  remove_standalone_page_numbers: boolean;
  remove_standalone_roman_page_numbers: boolean;
  remove_page_indicators: boolean;
  remove_page_delimiters: boolean;
  lowercase: boolean;
  trim_lines: boolean;
  collapse_blank_lines: boolean;
  normalize_line_endings: boolean;
  normalize_unicode: boolean;
  replace_diacritics: boolean;
  extract_html: boolean;
  table_extraction_strategy: string;
  remove_headers: boolean;
  remove_footers: boolean;
  remove_footnotes: boolean;
  remove_endnotes: boolean;
  remove_comments: boolean;
  remove_table_of_contents: boolean;
  remove_patterns: string[];
  replace_patterns: ReplacementRule[];
}


let allFiles: DocumentRecord[] = [];
let visibleFiles: DocumentRecord[] = [];
let selectedIndices: Set<number> = new Set();
let debounceTimer: number | null = null;
let currentCorpusRoot: string | null = null;

let activeCleaningConfig: CleaningConfig = {
  join_line_breaks: false,
  normalize_irregular_line_breaks: false,
  remove_standalone_page_numbers: false,
  remove_standalone_roman_page_numbers: false,
  remove_page_indicators: false,
  remove_page_delimiters: false,
  lowercase: false,
  normalize_line_endings: true,
  trim_lines: true,
  collapse_blank_lines: true,
  normalize_unicode: true,
  replace_diacritics: false,
  extract_html: true,
  table_extraction_strategy: "TabSeparated",
  remove_headers: false,
  remove_footers: false,
  remove_footnotes: false,
  remove_endnotes: false,
  remove_comments: false,
  remove_table_of_contents: false,
  remove_patterns: [],
  replace_patterns: []
};

// DOM Elements
// DOM Elements
const fileList = document.getElementById("file-list") as HTMLUListElement;
const searchInput = document.getElementById("search-input") as HTMLInputElement;
const filesStatus = document.getElementById("files-status") as HTMLDivElement;
const corpusSummary = document.getElementById("corpus-summary") as HTMLDivElement;
const previewContent = document.getElementById("preview-content") as HTMLDivElement;
const processedPreviewContent = document.getElementById("processed-preview-content") as HTMLDivElement;
const statusBar = document.getElementById("status-bar") as HTMLElement;
const previewTabs = document.querySelectorAll(".right-panel .tab");
const previewTabContents = document.querySelectorAll(".right-panel .tab-content");

const settingsTabs = document.querySelectorAll("#settings-modal .tab");
const settingsTabContents = document.querySelectorAll("#settings-modal .tab-content");

const chkJoinLineBreaks = document.getElementById("chk-join-line-breaks") as HTMLInputElement;
const chkNormalizeIrregularLineBreaks = document.getElementById("chk-normalize-irregular-line-breaks") as HTMLInputElement;
const chkRemoveStandalonePageNumbers = document.getElementById("chk-remove-standalone-page-numbers") as HTMLInputElement;
const chkRemoveStandaloneRomanPageNumbers = document.getElementById("chk-remove-standalone-roman-page-numbers") as HTMLInputElement;
const chkRemovePageIndicators = document.getElementById("chk-remove-page-indicators") as HTMLInputElement;
const chkRemovePageDelimiters = document.getElementById("chk-remove-page-delimiters") as HTMLInputElement;

const chkLowercase = document.getElementById("chk-lowercase") as HTMLInputElement;
const chkNormalize = document.getElementById("chk-normalize") as HTMLInputElement;
const chkTrim = document.getElementById("chk-trim") as HTMLInputElement;
const chkCollapse = document.getElementById("chk-collapse") as HTMLInputElement;
const chkNormalizeUnicode = document.getElementById("chk-normalize-unicode") as HTMLInputElement;
const chkReplaceDiacritics = document.getElementById("chk-replace-diacritics") as HTMLInputElement;

const chkExtractHtml = document.getElementById("chk-extract-html") as HTMLInputElement;
const selTableExtraction = document.getElementById("sel-table-extraction") as HTMLSelectElement;

const chkRemoveHeaders = document.getElementById("chk-remove-headers") as HTMLInputElement;
const chkRemoveFooters = document.getElementById("chk-remove-footers") as HTMLInputElement;
const chkRemoveFootnotes = document.getElementById("chk-remove-footnotes") as HTMLInputElement;
const chkRemoveEndnotes = document.getElementById("chk-remove-endnotes") as HTMLInputElement;
const chkRemoveComments = document.getElementById("chk-remove-comments") as HTMLInputElement;
const chkRemoveToc = document.getElementById("chk-remove-toc") as HTMLInputElement;

const menuOpenDir = document.getElementById("menu-open-dir") as HTMLDivElement;
const menuOpenFiles = document.getElementById("menu-open-files") as HTMLDivElement;
const menuSaveCorpus = document.getElementById("menu-save-corpus") as HTMLDivElement;

const menuProcessingParams = document.getElementById("menu-processing-params") as HTMLDivElement;

const settingsModal = document.getElementById("settings-modal") as HTMLDivElement;
const cancelSettingsBtn = document.getElementById("cancel-settings-btn") as HTMLButtonElement;
const applySettingsBtn = document.getElementById("apply-settings-btn") as HTMLButtonElement;

const themeToggle = document.getElementById("theme-toggle") as HTMLButtonElement;

const previewSearchInput = document.getElementById("preview-search-input") as HTMLInputElement;
const previewMatchCount = document.getElementById("preview-match-count") as HTMLSpanElement;
const searchPrev = document.getElementById("search-prev") as HTMLButtonElement;
const searchNext = document.getElementById("search-next") as HTMLButtonElement;

let searchMatches: HTMLElement[] = [];
let currentMatchIndex = -1;
let currentSearchQuery = "";


// Initialize
function init() {
  // Sync active config from initial HTML state
  activeCleaningConfig.join_line_breaks = chkJoinLineBreaks.checked;
  activeCleaningConfig.normalize_irregular_line_breaks = chkNormalizeIrregularLineBreaks.checked;
  activeCleaningConfig.remove_standalone_page_numbers = chkRemoveStandalonePageNumbers.checked;
  activeCleaningConfig.remove_standalone_roman_page_numbers = chkRemoveStandaloneRomanPageNumbers.checked;
  activeCleaningConfig.remove_page_indicators = chkRemovePageIndicators.checked;
  activeCleaningConfig.remove_page_delimiters = chkRemovePageDelimiters.checked;
  activeCleaningConfig.lowercase = chkLowercase.checked;
  activeCleaningConfig.normalize_line_endings = chkNormalize.checked;
  activeCleaningConfig.trim_lines = chkTrim.checked;
  activeCleaningConfig.collapse_blank_lines = chkCollapse.checked;
  activeCleaningConfig.normalize_unicode = chkNormalizeUnicode.checked;
  activeCleaningConfig.replace_diacritics = chkReplaceDiacritics.checked;
  activeCleaningConfig.extract_html = chkExtractHtml.checked;
  activeCleaningConfig.table_extraction_strategy = selTableExtraction.value;
  activeCleaningConfig.remove_headers = chkRemoveHeaders.checked;
  activeCleaningConfig.remove_footers = chkRemoveFooters.checked;
  activeCleaningConfig.remove_footnotes = chkRemoveFootnotes.checked;
  activeCleaningConfig.remove_endnotes = chkRemoveEndnotes.checked;
  activeCleaningConfig.remove_comments = chkRemoveComments.checked;
  activeCleaningConfig.remove_table_of_contents = chkRemoveToc.checked;

  menuOpenDir.addEventListener("click", handleOpenDir);
  menuOpenFiles.addEventListener("click", handleOpenFiles);
  menuSaveCorpus.addEventListener("click", handleExport);

  themeToggle.addEventListener("click", () => {
    const current = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = current === "light" ? "dark" : "light";
  });

  previewSearchInput.addEventListener("input", () => {
    currentSearchQuery = previewSearchInput.value;
    performPreviewSearch();
  });
  searchPrev.addEventListener("click", () => navigateSearch(-1));
  searchNext.addEventListener("click", () => navigateSearch(1));

  searchInput.addEventListener("input", handleSearch);

  previewTabs.forEach(tab => {
    tab.addEventListener("click", () => {
      const target = tab.getAttribute("data-target");
      previewTabs.forEach(t => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      previewTabContents.forEach(c => c.classList.remove("active"));
      
      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
      document.getElementById(target!)?.classList.add("active");
      performPreviewSearch();
    });
  });

  settingsTabs.forEach(tab => {
    tab.addEventListener("click", () => {
      const target = tab.getAttribute("data-target");
      settingsTabs.forEach(t => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      settingsTabContents.forEach(c => c.classList.remove("active"));
      
      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
      document.getElementById(target!)?.classList.add("active");
    });
  });

  menuProcessingParams.addEventListener("click", () => {
    // Populate draft state from active config
    chkJoinLineBreaks.checked = activeCleaningConfig.join_line_breaks;
    chkNormalizeIrregularLineBreaks.checked = activeCleaningConfig.normalize_irregular_line_breaks;
    chkRemoveStandalonePageNumbers.checked = activeCleaningConfig.remove_standalone_page_numbers;
    chkRemoveStandaloneRomanPageNumbers.checked = activeCleaningConfig.remove_standalone_roman_page_numbers;
    chkRemovePageIndicators.checked = activeCleaningConfig.remove_page_indicators;
    chkRemovePageDelimiters.checked = activeCleaningConfig.remove_page_delimiters;
    chkLowercase.checked = activeCleaningConfig.lowercase;
    chkNormalize.checked = activeCleaningConfig.normalize_line_endings;
    chkTrim.checked = activeCleaningConfig.trim_lines;
    chkCollapse.checked = activeCleaningConfig.collapse_blank_lines;
    chkNormalizeUnicode.checked = activeCleaningConfig.normalize_unicode;
    chkReplaceDiacritics.checked = activeCleaningConfig.replace_diacritics;
    chkExtractHtml.checked = activeCleaningConfig.extract_html;
    selTableExtraction.value = activeCleaningConfig.table_extraction_strategy;
    chkRemoveHeaders.checked = activeCleaningConfig.remove_headers;
    chkRemoveFooters.checked = activeCleaningConfig.remove_footers;
    chkRemoveFootnotes.checked = activeCleaningConfig.remove_footnotes;
    chkRemoveEndnotes.checked = activeCleaningConfig.remove_endnotes;
    chkRemoveComments.checked = activeCleaningConfig.remove_comments;
    chkRemoveToc.checked = activeCleaningConfig.remove_table_of_contents;
    
    // Reset modal to General tab by default when opened
    settingsTabs.forEach(t => {
      t.classList.remove("active");
      t.setAttribute("aria-selected", "false");
    });
    settingsTabContents.forEach(c => c.classList.remove("active"));
    const generalTab = document.querySelector('#settings-modal .tab[data-target="tab-general"]');
    if (generalTab) {
      generalTab.classList.add("active");
      generalTab.setAttribute("aria-selected", "true");
    }
    document.getElementById("tab-general")?.classList.add("active");
    
    settingsModal.classList.remove("hidden");
  });

  cancelSettingsBtn.addEventListener("click", () => settingsModal.classList.add("hidden"));

  applySettingsBtn.addEventListener("click", () => {
    // Save draft state to active config
    activeCleaningConfig.join_line_breaks = chkJoinLineBreaks.checked;
    activeCleaningConfig.normalize_irregular_line_breaks = chkNormalizeIrregularLineBreaks.checked;
    activeCleaningConfig.remove_standalone_page_numbers = chkRemoveStandalonePageNumbers.checked;
    activeCleaningConfig.remove_standalone_roman_page_numbers = chkRemoveStandaloneRomanPageNumbers.checked;
    activeCleaningConfig.remove_page_indicators = chkRemovePageIndicators.checked;
    activeCleaningConfig.remove_page_delimiters = chkRemovePageDelimiters.checked;
    activeCleaningConfig.lowercase = chkLowercase.checked;
    activeCleaningConfig.normalize_line_endings = chkNormalize.checked;
    activeCleaningConfig.trim_lines = chkTrim.checked;
    activeCleaningConfig.collapse_blank_lines = chkCollapse.checked;
    activeCleaningConfig.normalize_unicode = chkNormalizeUnicode.checked;
    activeCleaningConfig.replace_diacritics = chkReplaceDiacritics.checked;
    activeCleaningConfig.extract_html = chkExtractHtml.checked;
    activeCleaningConfig.table_extraction_strategy = selTableExtraction.value;
    activeCleaningConfig.remove_headers = chkRemoveHeaders.checked;
    activeCleaningConfig.remove_footers = chkRemoveFooters.checked;
    activeCleaningConfig.remove_footnotes = chkRemoveFootnotes.checked;
    activeCleaningConfig.remove_endnotes = chkRemoveEndnotes.checked;
    activeCleaningConfig.remove_comments = chkRemoveComments.checked;
    activeCleaningConfig.remove_table_of_contents = chkRemoveToc.checked;

    settingsModal.classList.add("hidden");

    // Refresh preview if files are selected
    if (selectedIndices.size > 0) {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(updatePreview, 150);
    }
  });



  // Accessibility: Escape to close modals and menus
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!settingsModal.classList.contains("hidden")) {
        settingsModal.classList.add("hidden");
      }

      document.querySelectorAll('.dropdown').forEach(d => d.classList.remove('is-open'));
    }
  });

  // Menu Dropdown Click Handling
  const dropdowns = document.querySelectorAll('.dropdown');

  dropdowns.forEach(dropdown => {
    const menuLabel = dropdown.querySelector('.menu-item');
    menuLabel?.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = dropdown.classList.contains('is-open');
      dropdowns.forEach(d => d.classList.remove('is-open'));
      if (!isOpen) {
        dropdown.classList.add('is-open');
      }
    });
  });

  document.addEventListener('click', () => {
    dropdowns.forEach(d => d.classList.remove('is-open'));
  });

  const dropdownItems = document.querySelectorAll('.dropdown-item');
  dropdownItems.forEach(item => {
    item.addEventListener('click', () => {
      dropdowns.forEach(d => d.classList.remove('is-open'));
    });
  });

  // Sidebar Resizing Logic
  const splitter = document.getElementById("sidebar-splitter");
  const leftPanel = document.querySelector(".left-panel") as HTMLElement;
  let isResizing = false;

  if (splitter && leftPanel) {
    splitter.addEventListener("mousedown", (e) => {
      isResizing = true;
      splitter.classList.add("active");
      document.body.style.cursor = "col-resize";
      e.preventDefault();
    });

    document.addEventListener("mousemove", (e) => {
      if (!isResizing) return;
      e.preventDefault();

      let newWidth = e.clientX;
      const maxW = Math.min(640, window.innerWidth * 0.55);

      if (newWidth < 240) newWidth = 240;
      if (newWidth > maxW) newWidth = maxW;

      leftPanel.style.width = `${newWidth}px`;
    });

    document.addEventListener("mouseup", () => {
      if (isResizing) {
        isResizing = false;
        splitter.classList.remove("active");
        document.body.style.cursor = "default";
      }
    });
  }
}

function clearStateForLoad() {
  allFiles = [];
  visibleFiles = [];
  selectedIndices.clear();
  previewContent.textContent = "Select files from the left panel to preview their contents.";
  processedPreviewContent.textContent = "Select files from the left panel to preview processed text.";
  updateFileList();
}

async function handleOpenDir() {
  const selected = await open({
    directory: true,
    multiple: false,
  });
  if (selected === null || Array.isArray(selected)) {
    statusBar.textContent = "Open directory cancelled.";
    return;
  }

  try {
    statusBar.textContent = "Scanning...";
    clearStateForLoad();

    const report: ScanReport = await invoke("scan_directory_command", { path: selected });

    currentCorpusRoot = report.root;
    allFiles = report.files;
    visibleFiles = [...allFiles];

    renderSummary(report.summary);
    updateFileList();

    statusBar.textContent = `Loaded ${allFiles.length} files.`;
    updateWordCount();
  } catch (error) {
    statusBar.textContent = `Error: ${error}`;
    console.error(error);
  }
}

async function handleOpenFiles() {
  const selected = await open({
    multiple: true,
    filters: [{ name: "Supported Documents", extensions: ["txt", "html", "htm", "docx", "pdf"] }]
  });
  if (selected === null || !Array.isArray(selected)) {
    statusBar.textContent = "Open files cancelled.";
    return;
  }

  try {
    statusBar.textContent = "Loading files...";
    clearStateForLoad();

    const report: ScanReport = await invoke("load_files_command", { paths: selected });

    currentCorpusRoot = report.root;
    allFiles = report.files;
    visibleFiles = [...allFiles];

    renderSummary(report.summary);
    updateFileList();

    statusBar.textContent = `Loaded ${allFiles.length} files.`;
    updateWordCount();
  } catch (error) {
    statusBar.textContent = `Error: ${error}`;
    console.error(error);
  }
}

function renderSummary(summary: CorpusSummary) {
  const totalFiles = summary.files_supported;
  const sizeMB = summary.total_size_bytes / (1024 * 1024);
  const avgSizeBytes = totalFiles > 0 ? summary.total_size_bytes / totalFiles : 0;

  let avgSizeStr = "0 MB";
  if (avgSizeBytes > 0) {
    if (avgSizeBytes < 1024 * 1024) {
      avgSizeStr = (avgSizeBytes / 1024).toFixed(2) + " KB";
    } else {
      avgSizeStr = (avgSizeBytes / (1024 * 1024)).toFixed(2) + " MB";
    }
  }

  corpusSummary.innerHTML = `
    <div class="summary-header">Corpus Summary</div>
    <div class="summary-grid">
      <div class="summary-metric">
        <div class="summary-value">${totalFiles}</div>
        <div class="summary-label">Total Files</div>
      </div>
      <div class="summary-metric">
        <div class="summary-value">${sizeMB.toFixed(2)} MB</div>
        <div class="summary-label">Total Size</div>
      </div>
      <div class="summary-metric">
        <div class="summary-value">${avgSizeStr}</div>
        <div class="summary-label">Average File</div>
      </div>
      <div class="summary-metric">
        <div class="summary-value" id="summary-total-words">Calculating...</div>
        <div class="summary-label">Total Word Count</div>
      </div>
      <div class="summary-metric full-width">
        <div class="summary-value" id="summary-avg-words">Calculating...</div>
        <div class="summary-label">Avg Words / File</div>
      </div>
    </div>
    <div class="summary-diagnostics">
      Types: TXT ${summary.document_type_counts.text}, HTML ${summary.document_type_counts.html}, DOCX ${summary.document_type_counts.docx}, PDF ${summary.document_type_counts.pdf}
    </div>
  `;
}

async function updateWordCount() {
  const totalWordsEl = document.getElementById('summary-total-words');
  const avgWordsEl = document.getElementById('summary-avg-words');
  if (!totalWordsEl || !avgWordsEl) return;

  if (allFiles.length === 0) {
    totalWordsEl.textContent = '0';
    avgWordsEl.textContent = '0';
    return;
  }

  try {
    const totalWords = await invoke<number>("compute_word_count_command", { records: allFiles });
    const avgWords = totalWords / allFiles.length;

    totalWordsEl.textContent = totalWords.toLocaleString();
    avgWordsEl.textContent = avgWords.toLocaleString(undefined, { maximumFractionDigits: 2 });
  } catch (err) {
    totalWordsEl.textContent = 'Error';
    avgWordsEl.textContent = 'Error';
    console.error("Failed to compute word count", err);
  }
}

function handleSearch() {
  const query = searchInput.value.toLowerCase();
  if (!query) {
    visibleFiles = [...allFiles];
  } else {
    visibleFiles = allFiles.filter(f =>
      f.relative_path.toLowerCase().includes(query)
    );
  }
  selectedIndices.clear();
  updateFileList();
}

function updateFileList() {
  filesStatus.textContent = `${allFiles.length} loaded | ${selectedIndices.size} selected`;

  // Clear list
  fileList.innerHTML = '';

  // Render visible files
  // For thousands of files without virtualization, we just append them. It might be slightly slow but acceptable for a spike.
  const fragment = document.createDocumentFragment();

  visibleFiles.forEach((file, index) => {
    const li = document.createElement("li");
    // Extract basename for display
    const parts = file.relative_path.split(/[/\\]/);
    li.textContent = parts[parts.length - 1];
    li.title = file.relative_path;

    if (selectedIndices.has(index)) {
      li.classList.add("selected");
    }

    li.addEventListener("click", (e) => handleFileSelect(e, index));
    fragment.appendChild(li);
  });

  fileList.appendChild(fragment);
  updatePreview();
}

function handleFileSelect(event: MouseEvent, index: number) {
  if (event.ctrlKey || event.metaKey) {
    if (selectedIndices.has(index)) {
      selectedIndices.delete(index);
    } else {
      selectedIndices.add(index);
    }
  } else if (event.shiftKey && selectedIndices.size > 0) {
    const lastSelected = Array.from(selectedIndices).pop()!;
    const start = Math.min(lastSelected, index);
    const end = Math.max(lastSelected, index);
    selectedIndices.clear();
    for (let i = start; i <= end; i++) {
      selectedIndices.add(i);
    }
  } else {
    selectedIndices.clear();
    selectedIndices.add(index);
  }

  // Re-render selection classes (could be optimized)
  Array.from(fileList.children).forEach((child, i) => {
    if (selectedIndices.has(i)) {
      child.classList.add("selected");
    } else {
      child.classList.remove("selected");
    }
  });

  filesStatus.textContent = `${allFiles.length} loaded | ${selectedIndices.size} selected`;

  // Debounce preview
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(updatePreview, 150);
}


async function updatePreview() {
  if (selectedIndices.size === 0) {
    previewContent.innerHTML = "Select files from the left panel to preview their contents.";
    processedPreviewContent.innerHTML = "Select files from the left panel to preview processed text.";
    statusBar.textContent = `Loaded ${allFiles.length} files.`;
    return;
  }

  const selectedRecords = Array.from(selectedIndices).map(i => visibleFiles[i]);
  const cap = 100;
  const isCapped = selectedRecords.length > cap;

  statusBar.textContent = `Previewing processed text...`;

  try {
    const [original, processed] = await Promise.all([
      invoke<CombinedPreview>("preview_files_command", {
        records: selectedRecords,
        maxCharsPerFile: 2000,
        includePaths: true,
        maxFiles: cap
      }),
      invoke<CombinedPreview>("preview_processed_files_command", {
        records: selectedRecords,
        maxCharsPerFile: 2000,
        includePaths: true,
        maxFiles: cap,
        cleaningConfig: activeCleaningConfig
      })
    ]);

    renderPreviewCards(previewContent, original.files);
    renderPreviewCards(processedPreviewContent, processed.files);

    performPreviewSearch();

    if (isCapped) {
      statusBar.textContent = `Processed preview ready for ${selectedRecords.length} selected files. Showing capped excerpts (max ${cap} files).`;
    } else {
      statusBar.textContent = `Processed preview ready for ${selectedRecords.length} selected files.`;
    }
  } catch (error) {
    previewContent.textContent = `Error loading preview: ${error}`;
    processedPreviewContent.textContent = `Error loading preview: ${error}`;
    statusBar.textContent = `Error loading preview.`;
  }
}

function escapeHtml(unsafe: string) {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function parseAndHighlightTables(text: string, query: string): string {
  const lines = text.split('\n');
  let outHtml = "";
  
  const processStr = (s: string) => {
    if (!query) return escapeHtml(s);
    const lowerS = s.toLowerCase();
    const lowerQ = query.toLowerCase();
    let idx = 0;
    let newHtml = "";
    while (true) {
      const found = lowerS.indexOf(lowerQ, idx);
      if (found === -1) {
        newHtml += escapeHtml(s.substring(idx));
        break;
      }
      newHtml += escapeHtml(s.substring(idx, found));
      newHtml += `<mark class="search-match">${escapeHtml(s.substring(found, found + lowerQ.length))}</mark>`;
      idx = found + lowerQ.length;
    }
    return newHtml;
  };

  let tableActive = false;
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('\t')) {
      if (!tableActive) {
        tableActive = true;
        outHtml += '<table class="preview-ui-table"><tbody>';
      }
      outHtml += '<tr>';
      const cells = line.split('\t');
      for (const cell of cells) {
        outHtml += `<td>${processStr(cell)}</td>`;
      }
      outHtml += '</tr>';
    } else {
      if (tableActive) {
        tableActive = false;
        outHtml += '</tbody></table>';
      }
      // Only append newline if it's not the very last empty line to prevent double spacing
      outHtml += `${processStr(line)}${i < lines.length - 1 ? '\n' : ''}`;
    }
  }
  
  if (tableActive) {
    outHtml += '</tbody></table>';
  }
  
  return outHtml;
}

function renderPreviewCards(container: HTMLDivElement, files: FilePreview[]) {
  container.innerHTML = "";
  files.forEach((file, index) => {
    const card = document.createElement("div");
    card.className = "file-card";

    const header = document.createElement("div");
    header.className = "file-card-header";

    const titleArea = document.createElement("div");
    titleArea.className = "file-card-title-area";

    const fileNum = document.createElement("div");
    fileNum.className = "file-card-num";
    fileNum.textContent = `File ${index + 1} of ${files.length}`;

    const filename = document.createElement("div");
    filename.className = "file-card-title";
    const parts = file.relative_path.split(/[\/]/);
    filename.textContent = parts[parts.length - 1];

    const path = document.createElement("div");
    path.className = "file-card-path";
    path.textContent = file.source_path;

    titleArea.appendChild(fileNum);
    titleArea.appendChild(filename);
    titleArea.appendChild(path);

    const badges = document.createElement("div");
    badges.className = "file-card-badges";

    if (file.truncated) {
      const truncBadge = document.createElement("span");
      truncBadge.className = "badge";
      truncBadge.textContent = "2,000 char preview";
      badges.appendChild(truncBadge);
      header.appendChild(badges);
    }

    header.appendChild(titleArea);

    const body = document.createElement("div");
    body.className = "file-card-body";
    (body as any).dataset.originalText = file.text;
    body.innerHTML = parseAndHighlightTables(file.text, "");

    card.appendChild(header);
    card.appendChild(body);
    container.appendChild(card);
  });
}

function performPreviewSearch() {
  // Clear previous matches by restoring original text
  const activeTabContent = document.querySelector(".right-panel .tab-content.active .preview-cards-container");
  if (!activeTabContent) return;

  const bodies = activeTabContent.querySelectorAll(".file-card-body");

  if (!currentSearchQuery) {
    bodies.forEach((body: any) => {
      const text = body.dataset.originalText || "";
      body.innerHTML = parseAndHighlightTables(text, "");
    });
    searchMatches = [];
    currentMatchIndex = -1;
    updateSearchUI();
    return;
  }

  searchMatches = [];
  const lowerQuery = currentSearchQuery.toLowerCase();

  bodies.forEach((body: any) => {
    const text = body.dataset.originalText || "";
    if (!text.toLowerCase().includes(lowerQuery)) {
      body.innerHTML = parseAndHighlightTables(text, "");
      return;
    }

    body.innerHTML = parseAndHighlightTables(text, currentSearchQuery);
  });

  searchMatches = Array.from(activeTabContent.querySelectorAll("mark.search-match")) as HTMLElement[];
  currentMatchIndex = searchMatches.length > 0 ? 0 : -1;

  if (currentMatchIndex >= 0) {
    highlightCurrentMatch();
  }
  updateSearchUI();
}

function navigateSearch(dir: number) {
  if (searchMatches.length === 0) return;

  if (currentMatchIndex >= 0) {
    searchMatches[currentMatchIndex].classList.remove("current-match");
  }

  currentMatchIndex += dir;
  if (currentMatchIndex < 0) currentMatchIndex = searchMatches.length - 1;
  if (currentMatchIndex >= searchMatches.length) currentMatchIndex = 0;

  highlightCurrentMatch();
  updateSearchUI();
}

function highlightCurrentMatch() {
  const el = searchMatches[currentMatchIndex];
  el.classList.add("current-match");
  el.scrollIntoView({ behavior: "smooth", block: "center" });
}

function updateSearchUI() {
  if (searchMatches.length > 0) {
    previewMatchCount.textContent = `${currentMatchIndex + 1} of ${searchMatches.length} matches`;
    searchPrev.disabled = false;
    searchNext.disabled = false;
  } else if (currentSearchQuery) {
    previewMatchCount.textContent = "0 matches";
    searchPrev.disabled = true;
    searchNext.disabled = true;
  } else {
    previewMatchCount.textContent = "";
    searchPrev.disabled = true;
    searchNext.disabled = true;
  }
}
async function handleExport() {
  if (allFiles.length === 0) {
    statusBar.textContent = "No files loaded. Open a corpus before saving.";
    return;
  }



  const selected = await open({
    directory: true,
    multiple: false,
    defaultPath: currentCorpusRoot ? currentCorpusRoot : undefined,
  });
  if (selected === null || Array.isArray(selected)) {
    statusBar.textContent = "Save cancelled.";
    return;
  }

  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, '0');
  const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const exportDirName = `CorpusAid_Export_${timestamp}`;
  const separator = selected.includes("\\") ? "\\" : "/";
  const targetDir = `${selected}${selected.endsWith(separator) ? "" : separator}${exportDirName}`;

  statusBar.textContent = "Saving processed corpus... please wait.";
  menuSaveCorpus.style.pointerEvents = "none";
  menuSaveCorpus.style.opacity = "0.5";
  document.body.style.cursor = "wait";
  document.body.classList.add("is-exporting");

  // Yield to browser to paint busy state
  await new Promise(requestAnimationFrame);
  await new Promise(resolve => setTimeout(resolve, 50));

  try {
    const report: ExportReport = await invoke("export_corpus_command", {
      records: allFiles,
      outputDir: targetDir,
      cleaningConfig: activeCleaningConfig
    });

    statusBar.textContent = `Saved processed corpus: ${report.files_exported} files written to ${targetDir}`;
  } catch (error) {
    statusBar.textContent = `Save error: ${error}`;
    console.error("Save error", error);
  } finally {
    menuSaveCorpus.style.pointerEvents = "auto";
    menuSaveCorpus.style.opacity = "1";
    document.body.style.cursor = "default";
    document.body.classList.remove("is-exporting");
  }
}

document.addEventListener('DOMContentLoaded', init);
