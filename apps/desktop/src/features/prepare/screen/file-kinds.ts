import type { FileBatchSource } from "../../../generated/FileBatchSource";
import type { PdfKind } from "../../../generated/PdfKind";
import type { ProjectSourcePdfProfile } from "../../../generated/ProjectSourcePdfProfile";
import { number, plural } from "./view";

export type BatchKind = "plain" | PdfKind;
export type Method = "standard" | "force_ocr" | "by_page_origin";
export const kinds: Record<BatchKind, { name: string; short: string; description: string; methods: Method[] }> = {
  plain: { name: "Text, HTML and Word", short: "Text, HTML, Word", description: "The text is stored in the file and is read directly.", methods: [] },
  digital1: { name: "Digital PDF, one column", short: "Digital, one column", description: "The text is stored in the file, with the position of each word. Damage in the stored text is not always detected.", methods: ["standard", "force_ocr"] },
  digital2: { name: "Digital PDF, two columns or more", short: "Columns", description: "The text is stored in the file. The line drawn over the page shows the order in which the columns are read.", methods: ["standard", "force_ocr"] },
  scan_none: { name: "Scanned PDF", short: "Scanned", description: "The page is an image, and the text is recovered by OCR. Old type, stains, slanted lines and low resolution increase the errors.", methods: ["force_ocr"] },
  scan_text: { name: "Scanned PDF with embedded text", short: "With text", description: "The page is an image, and the file also stores the text of an earlier OCR.", methods: ["standard", "force_ocr"] },
  mixed: { name: "Digital and scanned pages", short: "Mixed", description: "Digital pages use the text stored in the file, and scanned pages use OCR.", methods: ["by_page_origin"] },
  damaged: { name: "Damaged embedded text", short: "Damaged", description: "The characters stored in the file do not correspond to those on the page.", methods: ["force_ocr", "standard"] },
  not_certain: { name: "Not certain", short: "Not certain", description: "The contents of these files do not indicate a batch. Each one can be moved to another.", methods: [] },
  unreadable: { name: "Unreadable", short: "Unreadable", description: "These files are left out of the project until they are replaced.", methods: [] },
};
export const labels: Record<Method, string> = { standard: "Embedded text", force_ocr: "OCR", by_page_origin: "By kind of page" };
export const isExtracted = (f: FileBatchSource) => ["processed", "processed_with_warnings", "text_extracted", "text_extracted_with_warnings"].includes(f.source.status);
export function currentProfile(file: FileBatchSource): ProjectSourcePdfProfile {
  const source = file.source;
  if (source.pdf_profile) return source.pdf_profile;
  if (["force_ocr", "ocr_if_needed", "ocr_required"].includes(source.extraction_route)) return "force_ocr";
  return source.extraction_route === "by_page_origin" ? "by_page_origin" : "standard";
}
export function kindOf(file: FileBatchSource): BatchKind | null {
  if (file.source.kind !== "pdf") return file.source.kind === "unknown" ? "unreadable" : "plain";
  const r = file.recognition;
  return r ? r.measured.kind === "unreadable" ? "unreadable" : r.moved_to ?? r.measured.kind : null;
}
export interface Batch { kind: BatchKind; files: FileBatchSource[]; pages: number; state: "ready" | "check" | "accepted" | "aside" | "out"; profile: ProjectSourcePdfProfile | null }
export function batches(records: Iterable<FileBatchSource>): Batch[] {
  const grouped = new Map<BatchKind, FileBatchSource[]>();
  for (const f of records) {
    const kind = kindOf(f);
    if (!kind) continue;
    const group = grouped.get(kind) ?? [];
    group.push(f);
    grouped.set(kind, group);
  }
  return (Object.keys(kinds) as BatchKind[]).flatMap(kind => {
    const files = grouped.get(kind);
    if (!files?.length) return [];
    const live = files.filter(f => !f.source.file_intake?.set_aside);
    const profiles = new Set(live.map(f => f.source.file_intake?.accepted_profile ?? (!f.source.file_intake?.awaiting_extraction && isExtracted(f) ? currentProfile(f) : null)));
    const profile = profiles.size === 1 ? [...profiles][0] : null;
    const pending = live.filter(f => f.source.file_intake?.awaiting_extraction);
    const explicit = live.some(f => f.source.file_intake?.accepted_profile);
    const movedWithoutAcceptance = live.some(f => f.recognition?.moved_to && !f.source.file_intake?.accepted_profile);
    const state = kind === "unreadable" ? "out" : !live.length ? "aside" : kind === "plain" ? "ready"
      : profile && !movedWithoutAcceptance && pending.every(f => f.source.file_intake?.accepted_profile === profile) ? "accepted"
      : kind === "digital1" && !explicit ? "ready" : "check";
    return [{ kind, files, pages: files.reduce((n, f) => n + (f.recognition?.measured.pages.length ?? 0), 0), state, profile }];
  });
}
export const stateLabels = { ready: "Ready", check: "To check", accepted: "Accepted", aside: "Set aside", out: "Left out" };
const reasons: Record<string, string> = {
  password: "Protected by a password", cannot_read: "File could not be read", cannot_open: "File could not be opened",
  no_pages: "No pages", no_content: "No content", too_few_letters: "Too few letters", unmapped_characters: "Characters without a Unicode value",
  insufficient_lines: "Too few lines", ambiguous_columns: "Columns not determined", wide_pages: "Wide pages", missing_pdfium: "PDF reader missing from the installation",
};
export function evidence(file: FileBatchSource): string {
  const r = file.recognition?.measured;
  if (!r) return file.source.kind === "pdf" ? "Not recognised" : file.source.extension?.toUpperCase() ?? "";
  const images = r.pages.reduce((n, p) => Math.max(n, p.image_cover), 0);
  const me = (n: number) => Number((100 * n).toFixed(1)) + "%";
  switch (r.kind) {
    case "digital1": return plural(r.digital_pages, "digital page") + ", columns on " + number(r.column_pages) + " of " + plural(r.pages_with_lines, "sampled page") + ", " + plural(r.sampled_letters, "sampled letter");
    case "digital2": return "Columns on " + number(r.column_pages) + " of " + plural(r.pages_with_lines, "sampled page");
    case "scan_none": case "scan_text": return "Images cover up to " + me(images) + " of the page, " + plural(r.scanned_with_text, "page") + " with embedded text";
    case "mixed": return plural(r.digital_pages, "digital page") + ", " + plural(r.scanned_pages, "scanned page");
    case "damaged": return me(r.unmapped_share) + " of the characters without a Unicode value";
    default: return (r.reason ? reasons[r.reason] ?? r.reason : "") + (r.kind === "not_certain" ? ", " + plural(r.sampled_letters, "sampled letter") : "");
  }
}
export function glyph(kind: BatchKind): string {
  const line = (x: number, w: number, rows = 8, y = 9) => Array.from({ length: rows }, (_, i) => `<path d="M${x} ${y + i * 4}h${i % 5 === 4 ? w * .6 : w}"/>`).join("");
  const scanned = `<g transform="rotate(-4 18 24)">${line(8, 20)}</g>`;
  const inner = kind === "digital2" ? line(6, 10.5) + line(19.5, 10.5)
    : kind === "scan_none" ? scanned : kind === "scan_text" ? scanned + `<g opacity=".45" transform="translate(2 1.8)">${line(8, 20)}</g>`
    : kind === "mixed" ? line(7, 22, 3) + '<path stroke-dasharray="3 2" d="M2 24h32"/>' + line(8, 20, 3, 30)
    : kind === "damaged" ? `<g stroke-dasharray="2 3">${line(7, 22)}</g>`
    : kind === "not_certain" ? '<path d="M13.2 18.5a4.8 4.8 0 1 1 7 4.3c-1.6.9-2.2 1.8-2.2 3.6M18 31.6v.2"/>'
    : kind === "unreadable" ? '<path d="M11 17l14 14M25 17L11 31"/>' : line(7, 22);
  return `<svg viewBox="0 0 36 47" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><rect x="1.5" y="1" width="33" height="45" rx="3"/><g opacity=".75">${inner}</g></svg>`;
}
