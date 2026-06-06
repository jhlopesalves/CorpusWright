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
  lowercase: boolean;
  trim_lines: boolean;
  collapse_blank_lines: boolean;
  normalize_line_endings: boolean;
  normalize_unicode: boolean;
  replace_diacritics: boolean;
  remove_patterns: string[];
  replace_patterns: ReplacementRule[];
}


// State
let allFiles: DocumentRecord[] = [];
let visibleFiles: DocumentRecord[] = [];
let selectedIndices: Set<number> = new Set();
let debounceTimer: number | null = null;

let activeCleaningConfig: CleaningConfig = {
  lowercase: false,
  normalize_line_endings: true,
  trim_lines: true,
  collapse_blank_lines: true,
  normalize_unicode: true,
  replace_diacritics: false,
  remove_patterns: [],
  replace_patterns: []
};

// DOM Elements
// DOM Elements
const fileList = document.getElementById("file-list") as HTMLUListElement;
const searchInput = document.getElementById("search-input") as HTMLInputElement;
const filesStatus = document.getElementById("files-status") as HTMLDivElement;
const corpusSummary = document.getElementById("corpus-summary") as HTMLDivElement;
const previewContent = document.getElementById("preview-content") as HTMLPreElement;
const processedPreviewContent = document.getElementById("processed-preview-content") as HTMLPreElement;
const statusBar = document.getElementById("status-bar") as HTMLElement;
const tabs = document.querySelectorAll(".tab");
const tabContents = document.querySelectorAll(".tab-content");

const chkLowercase = document.getElementById("chk-lowercase") as HTMLInputElement;
const chkNormalize = document.getElementById("chk-normalize") as HTMLInputElement;
const chkTrim = document.getElementById("chk-trim") as HTMLInputElement;
const chkCollapse = document.getElementById("chk-collapse") as HTMLInputElement;
const chkNormalizeUnicode = document.getElementById("chk-normalize-unicode") as HTMLInputElement;
const chkReplaceDiacritics = document.getElementById("chk-replace-diacritics") as HTMLInputElement;

const menuOpenDir = document.getElementById("menu-open-dir") as HTMLDivElement;
const menuOpenFiles = document.getElementById("menu-open-files") as HTMLDivElement;
const menuSaveCorpus = document.getElementById("menu-save-corpus") as HTMLDivElement;

const menuProcessingParams = document.getElementById("menu-processing-params") as HTMLDivElement;
const menuThemeDark = document.getElementById("menu-theme-dark") as HTMLDivElement;
const menuThemeLight = document.getElementById("menu-theme-light") as HTMLDivElement;

const settingsModal = document.getElementById("settings-modal") as HTMLDivElement;
const cancelSettingsBtn = document.getElementById("cancel-settings-btn") as HTMLButtonElement;
const applySettingsBtn = document.getElementById("apply-settings-btn") as HTMLButtonElement;

const exportModal = document.getElementById("export-modal") as HTMLDivElement;
const cancelExportBtn = document.getElementById("cancel-export-btn") as HTMLButtonElement;
const confirmExportBtn = document.getElementById("confirm-export-btn") as HTMLButtonElement;


// Initialize
function init() {
  // Sync active config from initial HTML state
  activeCleaningConfig.lowercase = chkLowercase.checked;
  activeCleaningConfig.normalize_line_endings = chkNormalize.checked;
  activeCleaningConfig.trim_lines = chkTrim.checked;
  activeCleaningConfig.collapse_blank_lines = chkCollapse.checked;
  activeCleaningConfig.normalize_unicode = chkNormalizeUnicode.checked;
  activeCleaningConfig.replace_diacritics = chkReplaceDiacritics.checked;

  menuOpenDir.addEventListener("click", handleOpenDir);
  menuOpenFiles.addEventListener("click", handleOpenFiles);
  menuSaveCorpus.addEventListener("click", () => {
    if (allFiles.length === 0) {
      statusBar.textContent = "No files loaded to save.";
      return;
    }
    exportModal.classList.remove("hidden");
  });

  menuThemeDark.addEventListener("click", () => document.documentElement.dataset.theme = "dark");
  menuThemeLight.addEventListener("click", () => document.documentElement.dataset.theme = "light");

  searchInput.addEventListener("input", handleSearch);
  
  tabs.forEach(tab => {
    tab.addEventListener("click", () => {
      const target = tab.getAttribute("data-target");
      tabs.forEach(t => t.classList.remove("active"));
      tabContents.forEach(c => c.classList.remove("active"));
      tab.classList.add("active");
      document.getElementById(target!)?.classList.add("active");
    });
  });

  menuProcessingParams.addEventListener("click", () => {
    // Populate draft state from active config
    chkLowercase.checked = activeCleaningConfig.lowercase;
    chkNormalize.checked = activeCleaningConfig.normalize_line_endings;
    chkTrim.checked = activeCleaningConfig.trim_lines;
    chkCollapse.checked = activeCleaningConfig.collapse_blank_lines;
    chkNormalizeUnicode.checked = activeCleaningConfig.normalize_unicode;
    chkReplaceDiacritics.checked = activeCleaningConfig.replace_diacritics;
    settingsModal.classList.remove("hidden");
  });
  
  cancelSettingsBtn.addEventListener("click", () => settingsModal.classList.add("hidden"));
  
  applySettingsBtn.addEventListener("click", () => {
    // Save draft state to active config
    activeCleaningConfig.lowercase = chkLowercase.checked;
    activeCleaningConfig.normalize_line_endings = chkNormalize.checked;
    activeCleaningConfig.trim_lines = chkTrim.checked;
    activeCleaningConfig.collapse_blank_lines = chkCollapse.checked;
    activeCleaningConfig.normalize_unicode = chkNormalizeUnicode.checked;
    activeCleaningConfig.replace_diacritics = chkReplaceDiacritics.checked;
    
    settingsModal.classList.add("hidden");
    
    // Refresh preview if files are selected
    if (selectedIndices.size > 0) {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(updatePreview, 150);
    }
  });

  cancelExportBtn.addEventListener("click", () => exportModal.classList.add("hidden"));
  confirmExportBtn.addEventListener("click", handleExport);

  // Accessibility: Escape to close modals and menus
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!settingsModal.classList.contains("hidden")) {
        settingsModal.classList.add("hidden");
      }
      if (!exportModal.classList.contains("hidden")) {
        exportModal.classList.add("hidden");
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
    filters: [{ name: "Supported Documents", extensions: ["txt", "html", "htm"] }]
  });
  if (selected === null || !Array.isArray(selected)) {
    statusBar.textContent = "Open files cancelled.";
    return;
  }

  try {
    statusBar.textContent = "Loading files...";
    clearStateForLoad();
    
    const report: ScanReport = await invoke("load_files_command", { paths: selected });
    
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
      Types: TXT ${summary.document_type_counts.text}, HTML ${summary.document_type_counts.html}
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
    previewContent.textContent = "Select files from the left panel to preview their contents.";
    processedPreviewContent.textContent = "Select files from the left panel to preview processed text.";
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
    
    previewContent.textContent = original.combined_text;
    processedPreviewContent.textContent = processed.combined_text;
    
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

async function handleExport() {
  if (allFiles.length === 0) {
    statusBar.textContent = "No files loaded. Open a corpus before saving.";
    return;
  }

  exportModal.classList.add("hidden");
  
  const selected = await open({
    directory: true,
    multiple: false,
  });
  if (selected === null || Array.isArray(selected)) {
    statusBar.textContent = "Save cancelled.";
    return;
  }

  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, '0');
  const timestamp = `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const exportDirName = `CorpusAid_Export_${timestamp}`;
  const separator = selected.includes("\\") ? "\\" : "/";
  const targetDir = `${selected}${selected.endsWith(separator) ? "" : separator}${exportDirName}`;

  statusBar.textContent = "Saving processed corpus...";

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
  }
}

document.addEventListener('DOMContentLoaded', init);
