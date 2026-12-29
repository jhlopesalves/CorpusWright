import type { TrialPage } from "../../../generated/TrialPage";
import type { TrialReading } from "../../../generated/TrialReading";
import type { TrialWord } from "../../../generated/TrialWord";
import { escape, number } from "./view";
import { labels, type Method } from "./file-kinds";

export interface TrialEvent {
  request_id: string; source_id: string; file_name: string; page_index: number;
  image_key: string; reading: TrialPage | null; error: string | null;
  completed: number; total: number;
}
export function reading(page: TrialEvent, method: Method, scanned: boolean): TrialReading | null {
  return (method === "force_ocr" || (method === "by_page_origin" && scanned) ? page.reading?.ocr : page.reading?.embedded) ?? null;
}
export function difficulty(r: TrialReading | null): number {
  return r ? r.mean_confidence === null ? -r.marked_count : r.mean_confidence : -Infinity;
}
export function methodCard(method: Method, selected: boolean, recommended: boolean, readings: (TrialReading | null)[], incomplete = false) {
  const available = readings.filter((r): r is TrialReading => r !== null);
  const count = available.reduce((n, r) => n + r.words.length, 0);
  const marked = available.reduce((n, r) => n + r.marked_count, 0);
  return `<button type="button" class="files-method" data-action="method:${method}" role="radio" aria-checked="${selected}" tabindex="${selected ? 0 : -1}">
    <i aria-hidden="true"></i><span><b>${labels[method]}</b>${recommended ? '<small>Recommended</small>' : ""}</span>
    <span class="files-measure" aria-hidden="true">${count && !incomplete ? `<progress max="${count}" value="${count - marked}"></progress>` : ""}</span>
    <span class="files-count">${available.length ? `<b>${number(count)} words</b><small>${incomplete ? "Comparison incomplete" : number(marked) + " marked"}</small>` : "Not read"}</span></button>`;
}

function writtenText(r: TrialReading): string {
  // Preserve whitespace and the extraction verbatim. Mark only an actual
  // sequential match, rather than substituting OCR output into stored text.
  let at = 0;
  const chunks: string[] = [];
  for (const word of r.words) {
    const start = r.text.indexOf(word.text, at);
    if (!word.text || start < 0) continue;
    chunks.push(escape(r.text.slice(at, start)));
    chunks.push(word.marked ? `<mark>${escape(word.text)}</mark>` : escape(word.text));
    at = start + word.text.length;
  }
  chunks.push(escape(r.text.slice(at)));
  return chunks.join("");
}
type Positioned = TrialWord & { bounds: NonNullable<TrialWord["bounds"]> };
function position(word: TrialWord): word is Positioned { return word.bounds !== null; }
export function facing(page: TrialPage, r: TrialReading, url: string, showOrder: boolean): string {
  const words = r.words.filter(position);
  const width = page.image_width;
  const height = page.image_height;
  const every = [...(page.embedded?.words ?? []), ...(page.ocr?.words ?? [])].filter(position);
  const left = Math.max(0, Math.min(1, ...every.map(w => w.bounds.left)) - .035);
  const top = Math.max(0, Math.min(1, ...every.map(w => w.bounds.top)) - .022);
  const right = Math.min(1, Math.max(0, ...every.map(w => w.bounds.right)) + .035);
  const bottom = Math.min(1, Math.max(0, ...every.map(w => w.bounds.bottom)) + .022);
  const crop = every.length && right > left && bottom > top ? [left, top, right - left, bottom - top] : [0, 0, 1, 1];
  const [x, y, w, h] = crop;
  const lines = words.map(({ bounds: b }) => `<rect class="files-read" x="${b.left * width}" y="${b.top * height}" width="${(b.right - b.left) * width}" height="${(b.bottom - b.top) * height}" rx="1"/>`).join("");
  const marks = words.filter(word => word.marked).map(({ bounds: b }) => `<path class="files-odd" d="M${b.left * width} ${b.bottom * height + 1}h${(b.right - b.left) * width}"/>`).join("");
  const order = showOrder && words.length ? `<polyline class="files-order" points="${words.map(({ bounds: b }) => `${b.left * width},${(b.top + b.bottom) * height / 2}`).join(" ")}"/>` : "";
  return `<div class="files-facing"><div class="files-leaf" data-crop="${crop.join(",")}" data-ratio="${w * width / (h * height)}">
    ${url ? `<img src="${escape(url)}" alt="The page, as an image"><svg viewBox="${x * width} ${y * height} ${w * width} ${h * height}" preserveAspectRatio="none" aria-hidden="true">${lines}${marks}${order}</svg>` : '<p role="status">Loading page image…</p>'}</div>
    <article aria-label="Text of the page" tabindex="0" class="files-reading">${writtenText(r)}</article></div>`;
}
