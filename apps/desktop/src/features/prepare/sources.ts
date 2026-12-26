/**
 * Provides ID-based project-source selection, paging, status, and import helpers.
 *
 * Source text preserves imported evidence. Processed text belongs to the active deterministic
 * cleaning configuration, and callers can inspect both through the shared source identity.
 */
import { invoke } from "./ipc";

import type { PdfOcrQuality } from "../../generated/PdfOcrQuality.js";
import type { ProjectSource } from "../../generated/ProjectSource.js";
import type { ProjectSourceExtractionRoute } from "../../generated/ProjectSourceExtractionRoute.js";
import type { ProjectSourceImportReview } from "../../generated/ProjectSourceImportReview.js";
import type { ProjectSourcePage } from "../../generated/ProjectSourcePage.js";
import type { ProjectSourcePdfProfile } from "../../generated/ProjectSourcePdfProfile.js";
import { state } from "../../app/state";

const PROJECT_SOURCES_UPDATED_EVENT = "corpuswright:project-sources-updated";

export interface ProjectSourcePdfHandlingOverride {
  path: string;
  pdfProfile: ProjectSourcePdfProfile;
  ocrQuality: PdfOcrQuality;
}

export interface ProjectSourceFastImportResult {
  imported: boolean;
  requiresPdfHandling: boolean;
  addedCount: number;
  duplicateCount: number;
  ignoredCount: number;
}

export interface ProjectSourceImportResult {
  addedCount: number;
  duplicateCount: number;
}

export interface ProjectSourceRemovalResult {
  removedCount: number;
  digest: string | null;
}

export function pathKey(path: string): string {
  return path.replace(/\\/g, "/").toLowerCase();
}

export function sourceHasExtractedText(source: ProjectSource): boolean {
  return source.status === "text_extracted"
    || source.status === "text_extracted_with_warnings"
    || source.status === "processed"
    || source.status === "processed_with_warnings";
}

export function sourceKindLabel(source: ProjectSource): string {
  switch (source.kind) {
    case "pdf": return "PDF";
    case "docx": return "DOCX";
    case "txt": return "TXT";
    case "html": return "HTML";
    case "unknown": return (source.extension ?? "file").toUpperCase();
  }
}

export function extractionRouteLabel(route: ProjectSourceExtractionRoute): string {
  switch (route) {
    case "embedded_text": return "embedded text";
    case "ocr_if_needed": return "legacy mixed OCR route";
    case "force_ocr": return "full OCR all pages";
    case "by_page_origin": return "by kind of page";
    case "ocr_required": return "OCR required";
    case "plain_text": return "plain text";
    case "docx_extract": return "DOCX extraction";
    case "html_extract": return "HTML extraction";
    case "unsupported": return "unsupported";
    case "undecided": return "route undecided";
  }
}

export function pdfProfileLabel(profile: ProjectSourcePdfProfile): string {
  switch (profile) {
    case "standard": return "Standard embedded text";
    case "layout_heavy": return "Layout-aware embedded text (experimental)";
    case "ocr_rescue": return "Full OCR all pages";
    case "force_ocr": return "Full OCR all pages";
    case "by_page_origin": return "By kind of page";
    case "no_automatic_ocr": return "Do not OCR automatically / embedded text only";
  }
}

export function pdfProfileShortLabel(profile: ProjectSourcePdfProfile): string {
  switch (profile) {
    case "standard": return "standard embedded text";
    case "layout_heavy": return "layout-aware embedded text";
    case "ocr_rescue": return "full OCR all pages";
    case "force_ocr": return "full OCR all pages";
    case "by_page_origin": return "by kind of page";
    case "no_automatic_ocr": return "embedded text only";
  }
}

export function reasonDescription(code: string): string | null {
  switch (code) {
    case "missing_file": return "The source file is missing.";
    case "permission_denied": return "The source file could not be read because permission was denied.";
    case "unsupported_file_type": return "This file type is not supported for corpus sources.";
    case "pdf_encrypted": return "The PDF is encrypted or password protected.";
    case "pdf_open_failed": return "The PDF could not be opened.";
    case "pdf_no_text_layer": return "The PDF has no usable embedded text layer.";
    case "ocr_required": return "OCR is required before source text can be previewed.";
    case "ocr_failed": return "OCR text extraction failed.";
    case "native_text_available": return "Native text is available for processing.";
    case "pdf_route_undecided": return "PDF diagnostics could not choose a confident extraction route.";
    case "ocr_planned":
    case "force_ocr_planned": return "Full-page OCR is planned for this PDF.";
    case "text_extraction_failed": return "Text extraction failed.";
    case "extraction_cancelled": return "Extraction was cancelled.";
    case "processing_warning": return "Processed text was generated with warnings.";
    case "low_text_density": return "Initial PDF diagnostics marked embedded text quality as suspicious.";
    case "layout_warning": return "Layout-aware extraction was used; inspect line order before export.";
    case "many_repeated_artifacts": return "Repeated extraction artefacts were reported.";
    case "ocr_generated":
    case "ocr_review_recommended": return "OCR-generated text should be reviewed before export.";
    case "layout_heavy_profile": return "Layout-aware extraction was used; inspect line order before export.";
    case "render_size_clamped": return "OCR render size was clamped; some pages may be incomplete.";
    case "text_extracted":
    case "processed_ok": return null;
    case "output_write_failed": return "Processed output could not be written.";
    case "parse_failed": return "The source could not be parsed.";
    default: return null;
  }
}

export function sourceReasonDescriptions(source: ProjectSource): string[] {
  const descriptions: string[] = [];
  const seen = new Set<string>();
  for (const code of source.reason_codes) {
    const description = reasonDescription(code);
    if (description && !seen.has(description)) {
      descriptions.push(description);
      seen.add(description);
    }
  }
  return descriptions;
}

export function selectedProjectSources(): ProjectSource[] {
  return Array.from(state.selectedProjectSourcesById.values());
}

export function projectSourceTotalCount(): number {
  return state.projectSourceSummary?.total_count ?? 0;
}

export function hasProjectSourceSelection(): boolean {
  return state.selectedProjectSourceIds.size > 0;
}

export function isProjectSourceSelected(sourceId: string): boolean {
  return state.selectedProjectSourceIds.has(sourceId);
}

export function clearProjectSourceSelection(): void {
  state.selectedProjectSourceIds.clear();
  state.selectedProjectSourcesById.clear();
}

export function rememberSelectedProjectSource(source: ProjectSource): void {
  state.selectedProjectSourceIds.add(source.id);
  state.selectedProjectSourcesById.set(source.id, source);
}

export function forgetSelectedProjectSource(sourceId: string): void {
  state.selectedProjectSourceIds.delete(sourceId);
  state.selectedProjectSourcesById.delete(sourceId);
}

export function normalizeProjectSource(source: ProjectSource): ProjectSource {
  const concreteReasonCodes = (source.reason_codes || []).filter(
    (code) =>
      code !== "text_extracted_with_warnings" &&
      code !== "processed_with_warnings" &&
      code !== "review_recommended" &&
      code !== "text_extracted" &&
      code !== "processed_ok"
  );

  let status = source.status;
  if (status === "text_extracted_with_warnings" && concreteReasonCodes.length === 0) {
    status = "text_extracted";
  }
  if (status === "processed_with_warnings" && concreteReasonCodes.length === 0) {
    status = "processed";
  }

  return {
    ...source,
    status,
    reason_codes: concreteReasonCodes,
  };
}

export async function loadProjectSourcesForActiveProject(offset = 0): Promise<ProjectSourcePage | null> {
  if (!state.activeProject) {
    state.projectSources = [];
    state.projectSourceSummary = null;
    return null;
  }
  const generation = ++state.projectSourceQueryGeneration;
  state.projectSourceQueryPending = true;
  window.dispatchEvent(new CustomEvent(PROJECT_SOURCES_UPDATED_EVENT));
  try {
    const page = await invoke<ProjectSourcePage>("query_project_sources_command", {
      rootPath: state.activeProject.rootPath,
      query: "",
      statusFilter: null,
      kindFilter: null,
      offset,
      limit: state.projectSourcePageLimit,
    });
    if (generation !== state.projectSourceQueryGeneration) {
      return null;
    }
    state.projectSources = page.items.map(normalizeProjectSource);
    state.projectSourceSummary = page.inventory_summary;
    return page;
  } finally {
    if (generation === state.projectSourceQueryGeneration) {
      state.projectSourceQueryPending = false;
      window.dispatchEvent(new CustomEvent(PROJECT_SOURCES_UPDATED_EVENT));
    }
  }
}

/** The source of a file, wherever it is in the list, or null when the project does not have it. */
export async function findProjectSource(path: string): Promise<ProjectSource | null> {
  if (!state.activeProject) return null;
  const page = await invoke<ProjectSourcePage>("query_project_sources_command", {
    rootPath: state.activeProject.rootPath,
    query: path,
    statusFilter: null,
    kindFilter: null,
    offset: 0,
    limit: state.projectSourcePageLimit,
  });
  const source = page.items.find((item) => pathKey(item.path) === pathKey(path));
  return source ? normalizeProjectSource(source) : null;
}

export async function fastImportFilesToActiveProject(
  paths: string[],
): Promise<ProjectSourceFastImportResult | null> {
  if (!state.activeProject || paths.length === 0) return null;
  return invoke<ProjectSourceFastImportResult>("fast_import_project_source_files_command", {
    rootPath: state.activeProject.rootPath,
    paths,
  });
}

export async function fastImportFolderToActiveProject(
  folderPath: string,
): Promise<ProjectSourceFastImportResult | null> {
  if (!state.activeProject) return null;
  return invoke<ProjectSourceFastImportResult>("fast_import_project_source_folder_command", {
    rootPath: state.activeProject.rootPath,
    folderPath,
  });
}

export async function reviewFilesForActiveProjectSources(paths: string[]): Promise<ProjectSourceImportReview | null> {
  if (!state.activeProject || paths.length === 0) {
    return null;
  }
  const review = await invoke<ProjectSourceImportReview>("review_project_source_files_import_command", {
    rootPath: state.activeProject.rootPath,
    paths,
  });
  if (review) {
    review.candidates = review.candidates.map(normalizeProjectSource);
  }
  return review;
}

export async function confirmFilesForActiveProjectSources(
  paths: string[],
  pdfHandlingOverrides: ProjectSourcePdfHandlingOverride[],
): Promise<ProjectSourceImportResult | null> {
  if (!state.activeProject || paths.length === 0) {
    return null;
  }
  return invoke<ProjectSourceImportResult>("confirm_project_source_files_import_command", {
    rootPath: state.activeProject.rootPath,
    paths,
    pdfHandlingOverrides,
  });
}

export async function reviewFolderForActiveProjectSources(path: string): Promise<ProjectSourceImportReview | null> {
  if (!state.activeProject) {
    return null;
  }
  const review = await invoke<ProjectSourceImportReview>("review_project_source_folder_import_command", {
    rootPath: state.activeProject.rootPath,
    folderPath: path,
  });
  if (review) {
    review.candidates = review.candidates.map(normalizeProjectSource);
  }
  return review;
}

export async function confirmFolderForActiveProjectSources(
  path: string,
  pdfHandlingOverrides: ProjectSourcePdfHandlingOverride[],
): Promise<ProjectSourceImportResult | null> {
  if (!state.activeProject) {
    return null;
  }
  return invoke<ProjectSourceImportResult>("confirm_project_source_folder_import_command", {
    rootPath: state.activeProject.rootPath,
    folderPath: path,
    pdfHandlingOverrides,
  });
}

const sessions = new WeakMap<object, { id: string; removed: number }>();

export function restorableCount(): number {
  return state.activeProject ? sessions.get(state.activeProject)?.removed ?? 0 : 0;
}

async function updateMembership(command: string, args: Record<string, unknown>) {
  const project = state.activeProject;
  if (!project) return null;
  const session = sessions.get(project) ?? { id: crypto.randomUUID(), removed: 0 };
  sessions.set(project, session);
  const result = await invoke<ProjectSourceRemovalResult>(command, {
    ...args, rootPath: project.rootPath, session: session.id,
  });
  if (project !== state.activeProject) return null;
  if (result.digest) project.prepareExclusionsDigest = result.digest;
  else delete project.prepareExclusionsDigest;
  session.removed = result.removedCount;
  return result;
}

export function restoreProjectSources() {
  return updateMembership("restore_project_sources_command", {});
}

export async function removeSelectedProjectSources(): Promise<ProjectSourceRemovalResult | null> {
  if (!hasProjectSourceSelection()) return null;
  return updateMembership("remove_project_source_selection_command", {
    allMatching: false,
    query: "",
    ids: Array.from(state.selectedProjectSourceIds),
    excludedIds: [],
  });
}
