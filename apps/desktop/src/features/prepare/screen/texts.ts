import type { ProjectSource } from "../../../generated/ProjectSource";
import type { PreparationTextSummary } from "../../../generated/PreparationTextSummary";
import { subcorpora, sourceLabels } from "./folders";
import { hasText } from "./inspection";
import { candidate, type Passages } from "./passages";
import { escape, number, plural, search } from "./view";
import { isProjectSourceSelected, selectedProjectSources } from "../sources";

export function unavailable(source: ProjectSource) {
  if (source.status === "failed") return "Extraction failed";
  if (source.status === "needs_ocr") return "Page images, pending OCR";
  return "Text not extracted";
}

export class Texts {
  sources: ProjectSource[];
  groups: ReturnType<typeof subcorpora>;
  summaries = new Map<string, PreparationTextSummary>();
  index = new Map<string, number>();
  expanded = new Set<string>();
  limits = new Map<string, number>();
  labels: Map<string, string>;
  filter = "";
  candidates = false;
  add = false;

  constructor(sources: ProjectSource[]) {
    this.sources = sources;
    this.groups = subcorpora(sources.map(source => source.path));
    this.labels = sourceLabels(sources.map(source => source.path));
    sources.forEach(({ path }, i) => this.index.set(path, i));
  }

  tools() {
    const selected = selectedProjectSources();
    if (selected.length) return `<span>${plural(selected.length, "text")} selected</span>
      <button data-action="remove">Remove from project</button><button data-action="clear">Clear selection</button>`
      + (selected.every(source => source.kind === "pdf") ? '<button data-action="extract">Extract text</button><button data-action="handling">PDF handling</button>' : "");
    return search("filter", "Filter by name", this.filter)
      + (this.sources.length > 60 ? `<label><input type="checkbox" data-field="candidates" ${this.candidates ? "checked" : ""}> Candidates only</label>` : "")
      + `<button data-action="add" aria-expanded="${this.add}">Add texts</button>`
      + (this.add ? '<button data-action="files">Add files</button><button data-action="folder">Add folder</button>' : "");
  }

  render(passages: Passages, current: string, extracting: Set<string>) {
    const groups: [string, {name:string; paths:string[]}][] = this.groups.size ? [...this.groups] : [["", { name: "", paths: [...this.index.keys()] }]];
    const folded = this.sources.length > 60 && this.groups.size > 1;
    const hasCandidate = (path: string) => passages.byPath.get(path)?.some(({ item }) => "first" in item || candidate(item));
    const query = this.filter.toLowerCase();
    let html = '<div class="prep-head"><span>Name</span><small><i class="found-key"></i> candidate <i class="cut-key"></i> excluded</small><span>Tokens</span></div>';
    let displayed = 0;
    groups.forEach(([key, group], id) => {
      const paths = group.paths.filter(path => path.toLowerCase().includes(query) && (!this.candidates || hasCandidate(path)));
      if (!paths.length) return;
      displayed += paths.length;
      const open = !folded || this.expanded.has(key);
      const limit = this.limits.get(key) ?? 100;
      if (this.groups.size) {
        const tokens = group.paths.reduce((sum, path) => sum + (this.summaries.get(path)?.after ?? 0), 0);
        const found = group.paths.filter(hasCandidate).length;
        const cut = group.paths.filter(path => {
          const summary = this.summaries.get(path);
          return summary && (summary.spans.length || summary.before !== summary.after);
        }).length;
        html += `<div class="prep-group"><button data-action="fold:${id}" aria-expanded="${open}" ${folded ? "" : "disabled"}>
          <b>${escape(group.name || "Ungrouped")}</b> ${plural(paths.length, "text")}
          ${found ? found + " with candidates" : ""} ${cut ? cut + " with exclusions" : ""}</button><span>${number(tokens)}</span></div>`;
      }
      if (!open) return;
      for (const path of paths.slice(0, limit)) {
        const i = this.index.get(path)!;
        const source = this.sources[i];
        const label = escape(this.labels.get(path) ?? source.file_name);
        const summary = this.summaries.get(path);
        const bar = (start: number, end: number, kind: string) => `<rect class="${kind}" x="${100 * start / Math.max(summary!.lines, 1)}%" width="${Math.max(2, 100 * (end - start + 1) / Math.max(summary!.lines, 1))}%" height="100%"/>`;
        const strip = summary ? `<svg aria-hidden="true">${(passages.byPath.get(path) ?? []).filter(({ item }) => "first" in item || candidate(item)).map(place => bar(place.start, place.end, "found")).join("")}${summary.spans.map(range => bar(range.start, range.end, "cut")).join("")}</svg><span>${number(summary.after)}</span>` : "";
        const checked = isProjectSourceSelected(source.id);
        html += `<div class="prep-source source-row${checked ? " selected" : ""}"><input type="checkbox" aria-label="Select ${label}" data-field="tick:${i}" ${checked ? "checked" : ""}>
          <button data-action="text:${i}" aria-current="${path === current}"><b class="file-name" title="${escape(path)}">${label}</b>
          ${extracting.has(path) ? "Extracting text" : hasText(source) ? strip || "Updating…" : unavailable(source)}</button></div>`;
      }
      if (paths.length > limit) html += `<button data-action="next:${id}">Show ${Math.min(100, paths.length - limit)} more</button>`;
    });
    return html + (displayed ? "" : `<p>${!this.sources.length ? "This corpus project has no source files yet." : query ? `No text name contains “${escape(this.filter)}”.` : "No text contains a candidate for exclusion."}</p>`);
  }
}
