import type { PdfAuditResult } from "../../../generated/PdfAuditResult";
import type { PdfOcrQuality } from "../../../generated/PdfOcrQuality";
import type { ProjectLanguage } from "../../../generated/ProjectLanguage";
import type { ProjectSource } from "../../../generated/ProjectSource";
import type { ProjectSourceImportReview } from "../../../generated/ProjectSourceImportReview";
import type { ProjectSourcePdfProfile } from "../../../generated/ProjectSourcePdfProfile";
import type { ProjectSourcePdfHandlingOverride } from "../sources";
import { escape, number, plural } from "../screen/view";

type Group = "embedded_text" | "ocr_required" | "unknown";
type Profile = Exclude<ProjectSourcePdfProfile, "ocr_rescue">;
type Item = {
  source: ProjectSource;
  group: Group;
  baseline: Profile;
  selected: Profile;
  quality: PdfOcrQuality;
  audit?: PdfAuditResult;
};

export interface ImportSourcesChoice {
  pdfHandlingOverrides: ProjectSourcePdfHandlingOverride[];
  extractTextNow: boolean;
}

const groups: [Group, string][] = [
  ["embedded_text", "With embedded text"],
  ["ocr_required", "Page images without embedded text"],
  ["unknown", "Undetermined"],
];
const methods: [Profile, string][] = [
  ["standard", "Embedded text"],
  // Joins the lines of neighbouring columns: named for the files that have it, no longer offered.
  ["layout_heavy", "Embedded text, ordered by layout (withdrawn)"],
  ["force_ocr", "OCR of all pages"],
  ["no_automatic_ocr", "Embedded text only (no automatic OCR)"],
];
/** Languages whose words the recognition model cannot write: it knows no letter with a diacritic. */
const accented: ProjectLanguage[] = ["pt", "fr"];
const qualities: [PdfOcrQuality, string][] = [["Fast", "Fast"], ["Balanced", "Balanced"], ["HighQuality", "High"]];
const canonical = (profile: ProjectSourcePdfProfile): Profile => profile === "ocr_rescue" ? "force_ocr" : profile;

function detection(source: ProjectSource, audit?: PdfAuditResult): Group {
  if (audit) return audit.embedded_text_detected ? "embedded_text" :
    audit.page_count !== null && audit.quality !== "unknown" ? "ocr_required" : "unknown";
  if (source.extraction_route === "embedded_text") return "embedded_text";
  if (source.status === "needs_ocr" || source.reason_codes.includes("pdf_no_text_layer") ||
    source.reason_codes.includes("ocr_required") || source.extraction_route === "ocr_required") return "ocr_required";
  return "unknown";
}

export function importSummary(review: ProjectSourceImportReview): string {
  const kinds: [ProjectSource["kind"], string][] = [["txt", "plain text"], ["html", "HTML"], ["docx", "Word"], ["pdf", "PDF"], ["unknown", "undetermined"]];
  const counts = kinds.map(([kind, label]) => {
    const count = review.candidates.filter(item => item.kind === kind).length;
    return count ? number(count) + " " + label : "";
  }).filter(Boolean);
  const skipped = [review.duplicate_count ? number(review.duplicate_count) + " already in the project" : "",
    review.ignored_count ? number(review.ignored_count) + " in an unsupported format" : ""].filter(Boolean);
  return plural(review.candidates.length, "file") + (counts.length ? ": " + counts.join(", ") : "") +
    (skipped.length ? ". Skipped: " + skipped.join(", ") : "") + ".";
}

function methodPicker(items: Item[], id: string, label: string, stored: boolean): string {
  const chosen = new Set(items.map(item => item.selected));
  const recommended = new Set(items.map(item => item.baseline));
  return `<span class="pdf-select"><select class="settings-select" data-method="${id}" aria-label="${escape(label)}">
    ${chosen.size > 1 ? '<option value="" selected disabled>Different for each file</option>' : ""}
    ${methods.filter(([profile]) => profile !== "layout_heavy" || items.some(item => item.baseline === profile)).map(([profile, name]) => `<option value="${profile}"${chosen.size === 1 && chosen.has(profile) ? " selected" : ""}>${name}${recommended.size === 1 && recommended.has(profile) ? stored ? ", stored" : ", recommended" : ""}</option>`).join("")}
  </select></span>`;
}

export function showPdfDialogue(review: ProjectSourceImportReview, stored: boolean, defaultQuality: PdfOcrQuality,
  language: ProjectLanguage | null, audits: PdfAuditResult[] = []): Promise<ImportSourcesChoice | null> {
  const dialog = document.querySelector<HTMLDialogElement>("#source-import-modal")!;
  const items: Item[] = review.candidates.filter(source => source.kind === "pdf").map(source => {
    const audit = audits.find(result => result.path === source.path);
    const group = detection(source, audit);
    const baseline = source.pdf_profile ? canonical(source.pdf_profile) : group === "ocr_required" ? "force_ocr" : "standard";
    return { source, group, baseline, selected: baseline, quality: source.ocr_quality ?? defaultQuality, audit };
  });
  if (!items.length) return Promise.resolve({ pdfHandlingOverrides: [], extractTextNow: false });
  let quality: PdfOcrQuality | null = null;
  const expanded = new Set<Group>();
  const title = stored ? "PDF handling" : "Files to add";
  let completed = false;
  const previous = document.activeElement as HTMLElement | null;

  function render() {
    const focus = document.activeElement as HTMLElement | null;
    const selector = focus && dialog.contains(focus) ? focus.id ? "#" + focus.id :
      [...Object.entries(focus.dataset)].map(([key, value]) => `[data-${key}="${value}"]`)[0] : undefined;
    const scroll = dialog.querySelector(".pdf-file-list")?.scrollTop ?? 0;
    const ocr = items.filter(item => item.selected === "force_ocr");
    const unreadable = ocr.length > 0 && language !== null && accented.includes(language);
    const effectiveQuality = new Set(ocr.map(item => quality ?? item.quality));
    const changed = items.some(item => item.selected !== item.baseline || (quality !== null && quality !== item.quality));
    dialog.innerHTML = `<form method="dialog">
      <h2 id="source-import-title">${title}</h2>
      <p class="pdf-lead">${stored ? plural(items.length, "selected file") + "." : escape(importSummary(review))}</p>
      <div class="pdf-heading"><h3>${stored ? "Method" : "PDF files"}</h3><button id="source-import-reset-pdf-handling" class="pdf-plain" type="button"${changed ? "" : " hidden"}>${stored ? "Restore stored methods" : "Restore recommended methods"}</button></div>
      <div class="pdf-file-list">${groups.map(([id, label]) => {
        const members = items.filter(item => item.group === id);
        if (!members.length) return "";
        const open = expanded.has(id);
        return `<div class="pdf-file-row"><button class="pdf-fold" type="button" data-group="${id}" aria-expanded="${open}"><b>${label}</b><small>${plural(members.length, "file")}</small></button>${methodPicker(members, "group-" + id, "Method for " + label.toLowerCase(), stored)}</div>
          ${open ? members.map(item => `<div class="pdf-file-row pdf-one"><span><b>${escape(item.source.file_name)}</b>${stored && item.audit ? `<small>${item.audit.page_count === null ? "Page count unknown." : plural(item.audit.page_count, "page") + "."} ${item.audit.embedded_text_detected ? "Embedded text." : item.audit.page_count === null ? "Contents not determined." : "No embedded text."}</small>` : ""}</span>${methodPicker([item], "file-" + items.indexOf(item), "Method for " + item.source.file_name, stored)}</div>`).join("") : ""}`;
      }).join("")}</div>
      <div class="pdf-ocr"${ocr.length ? "" : " hidden"}><span id="pdf-quality-label">OCR quality<small>For ${plural(ocr.length, "file")}. Higher quality takes longer.</small></span><div class="pdf-segment" role="group" aria-labelledby="pdf-quality-label">${qualities.map(([key, label]) => `<button type="button" data-quality="${key}" aria-pressed="${effectiveQuality.size === 1 && effectiveQuality.has(key)}">${label}</button>`).join("")}</div></div>
      ${unreadable ? '<p id="pdf-warning" class="pdf-warning">OCR does not recognise accented letters. Words with accents are extracted incorrectly.</p>' : ""}
      <footer><p>Source files are not modified.</p><button id="cancel-source-import-btn" class="pdf-plain" type="button">Cancel</button><button id="confirm-source-import-btn" class="pdf-plain" type="button">${stored ? "Save" : "Add only"}</button><button id="confirm-source-import-extract-btn" class="pdf-primary" type="button"${unreadable ? ' aria-describedby="pdf-warning"' : ""}>${stored ? "Save and extract again" : "Add and extract text"}</button></footer></form>`;
    dialog.querySelector<HTMLElement>(".pdf-file-list")!.scrollTop = scroll;
    if (selector) dialog.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }

  return new Promise(resolve => {
    function finish(extract: boolean | null) {
      if (completed) return;
      completed = true;
      dialog.close();
      dialog.onclick = null;
      dialog.onchange = null;
      dialog.oncancel = null;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
      resolve(extract === null ? null : {
        extractTextNow: extract,
        pdfHandlingOverrides: items.filter(item => !stored || item.selected !== item.baseline ||
          (quality !== null && quality !== item.quality)).map(item => ({
          path: item.source.path, pdfProfile: item.selected, ocrQuality: quality ?? item.quality,
        })),
      });
    }
    dialog.onclick = event => {
      const button = (event.target as Element).closest<HTMLButtonElement>("button");
      if (!button) return;
      if (button.id === "cancel-source-import-btn") return finish(null);
      if (button.id === "confirm-source-import-btn") return finish(false);
      if (button.id === "confirm-source-import-extract-btn") return finish(true);
      if (button.id === "source-import-reset-pdf-handling") {
        items.forEach(item => { item.selected = item.baseline; }); quality = null;
        render(); dialog.querySelector<HTMLElement>(".pdf-fold")?.focus(); return;
      }
      if (button.dataset.group) {
        const group = button.dataset.group as Group;
        if (expanded.has(group)) expanded.delete(group); else expanded.add(group);
      }
      if (button.dataset.quality) quality = button.dataset.quality as PdfOcrQuality;
      render();
    };
    dialog.onchange = event => {
      const select = event.target as HTMLSelectElement;
      const method = select.dataset.method;
      if (!method) return;
      const selected = select.value as Profile;
      if (method.startsWith("group-")) items.filter(item => item.group === method.slice(6)).forEach(item => { item.selected = selected; });
      else items[Number(method.slice(5))].selected = selected;
      render();
    };
    dialog.oncancel = event => { event.preventDefault(); finish(null); };
    render();
    dialog.showModal();
  });
}
