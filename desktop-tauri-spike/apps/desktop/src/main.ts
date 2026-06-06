import { invoke } from "@tauri-apps/api/core";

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
  remove_patterns: [],
  replace_patterns: []
};

// DOM Elements
const dirInput = document.getElementById("dir-input") as HTMLInputElement;
const scanBtn = document.getElementById("scan-btn") as HTMLButtonElement;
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

const menuProcessingParams = document.getElementById("menu-processing-params") as HTMLDivElement;
const settingsModal = document.getElementById("settings-modal") as HTMLDivElement;
const cancelSettingsBtn = document.getElementById("cancel-settings-btn") as HTMLButtonElement;
const applySettingsBtn = document.getElementById("apply-settings-btn") as HTMLButtonElement;

const exportBtn = document.getElementById("export-btn") as HTMLButtonElement;
const exportModal = document.getElementById("export-modal") as HTMLDivElement;
const cancelExportBtn = document.getElementById("cancel-export-btn") as HTMLButtonElement;
const confirmExportBtn = document.getElementById("confirm-export-btn") as HTMLButtonElement;
const exportDirInput = document.getElementById("export-dir-input") as HTMLInputElement;
const rescanBtn = document.getElementById("rescan-btn") as HTMLButtonElement;


// Initialize
function init() {
  // Sync active config from initial HTML state
  activeCleaningConfig.lowercase = chkLowercase.checked;
  activeCleaningConfig.normalize_line_endings = chkNormalize.checked;
  activeCleaningConfig.trim_lines = chkTrim.checked;
  activeCleaningConfig.collapse_blank_lines = chkCollapse.checked;

  scanBtn.addEventListener("click", handleScan);
  rescanBtn.addEventListener("click", handleScan);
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
    settingsModal.classList.remove("hidden");
  });
  
  cancelSettingsBtn.addEventListener("click", () => settingsModal.classList.add("hidden"));
  
  applySettingsBtn.addEventListener("click", () => {
    // Save draft state to active config
    activeCleaningConfig.lowercase = chkLowercase.checked;
    activeCleaningConfig.normalize_line_endings = chkNormalize.checked;
    activeCleaningConfig.trim_lines = chkTrim.checked;
    activeCleaningConfig.collapse_blank_lines = chkCollapse.checked;
    
    settingsModal.classList.add("hidden");
    
    // Refresh preview if files are selected
    if (selectedIndices.size > 0) {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(updatePreview, 150);
    }
  });

  exportBtn.addEventListener("click", () => {
    if (allFiles.length === 0) {
      statusBar.textContent = "No files loaded to export.";
      return;
    }
    exportDirInput.value = ""; // Clear or keep previous? Keeping is fine, let's just show it.
    exportModal.classList.remove("hidden");
    exportDirInput.focus();
  });
  
  cancelExportBtn.addEventListener("click", () => exportModal.classList.add("hidden"));
  confirmExportBtn.addEventListener("click", handleExport);

  // Accessibility: Escape to close modals
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!settingsModal.classList.contains("hidden")) {
        settingsModal.classList.add("hidden");
      }
      if (!exportModal.classList.contains("hidden")) {
        exportModal.classList.add("hidden");
      }
    }
  });
}

async function handleScan() {
  const path = dirInput.value.trim();
  if (!path) return;

  try {
    statusBar.textContent = "Scanning...";
    scanBtn.disabled = true;
    allFiles = [];
    visibleFiles = [];
    selectedIndices.clear();
    updateFileList();
    
    const report: ScanReport = await invoke("scan_directory_command", { path });
    
    allFiles = report.files;
    visibleFiles = [...allFiles];
    
    renderSummary(report.summary);
    updateFileList();
    
    statusBar.textContent = `Loaded ${allFiles.length} files.`;
  } catch (error) {
    statusBar.textContent = `Error: ${error}`;
    console.error(error);
  } finally {
    scanBtn.disabled = false;
  }
}

function renderSummary(summary: CorpusSummary) {
  const mb = (summary.total_size_bytes / (1024 * 1024)).toFixed(2);
  corpusSummary.innerHTML = `
    <strong>Corpus Summary</strong><br>
    Root: ${summary.root}<br>
    Discovered: ${summary.files_discovered}<br>
    Supported: ${summary.files_supported}<br>
    Ignored: ${summary.files_ignored}<br>
    Size: ${mb} MB<br>
    Types: TXT(${summary.document_type_counts.text}) HTML(${summary.document_type_counts.html})
  `;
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
  const outputDir = exportDirInput.value.trim();
  if (!outputDir) {
    alert("Please enter an output directory path.");
    return;
  }
  
  if (allFiles.length === 0) return;

  exportModal.classList.add("hidden");
  statusBar.textContent = "Exporting processed corpus...";
  exportBtn.disabled = true;

  try {
    const report: ExportReport = await invoke("export_corpus_command", {
      records: allFiles,
      outputDir,
      cleaningConfig: activeCleaningConfig
    });
    
    statusBar.textContent = `Export complete: ${report.files_exported} files written.`;
  } catch (error) {
    statusBar.textContent = `Export error: ${error}`;
    console.error("Export error", error);
  } finally {
    exportBtn.disabled = false;
  }
}

document.addEventListener('DOMContentLoaded', init);
