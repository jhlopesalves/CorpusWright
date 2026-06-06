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


// Initialize
function init() {
  scanBtn.addEventListener("click", handleScan);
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

  [chkLowercase, chkNormalize, chkTrim, chkCollapse].forEach(chk => {
    chk.addEventListener("change", () => {
      if (selectedIndices.size > 0) {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = window.setTimeout(updatePreview, 150);
      }
    });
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

  const cleaningConfig: CleaningConfig = {
    lowercase: chkLowercase.checked,
    normalize_line_endings: chkNormalize.checked,
    trim_lines: chkTrim.checked,
    collapse_blank_lines: chkCollapse.checked,
    remove_patterns: [],
    replace_patterns: []
  };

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
        cleaningConfig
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

document.addEventListener('DOMContentLoaded', init);
