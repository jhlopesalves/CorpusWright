import { inBrowser } from "../../../app/surface";
import type { ProjectSource } from "../../../generated/ProjectSource";
import type { PreparationTextSummary } from "../../../generated/PreparationTextSummary";
import { folderInside, subcorpora, sourceLabels } from "./folders";
import { hasText } from "./inspection";
import { candidate, type Passages } from "./passages";
import { escape, number, plural, search } from "./view";
import { forgetSelectedProjectSource, isProjectSourceSelected, rememberSelectedProjectSource, selectedProjectSources } from "../sources";

export function unavailable(source: ProjectSource) {
  if (source.status === "failed") return "Extraction failed";
  if (source.status === "needs_ocr") return "Page images, pending OCR";
  return "Text not extracted";
}

const hasCandidate = (passages: Passages, path: string) =>
  passages.byPath.get(path)?.some(({ item }) => "first" in item || candidate(item));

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
  /** The box used last, where a range begins. */
  last = "";
  private root: string;

  constructor(sources: ProjectSource[], root = "") {
    this.sources = sources;
    this.root = root;
    this.groups = subcorpora(sources.map(source => source.path));
    this.labels = sourceLabels(sources.map(source => source.path));
    sources.forEach(({ path }, i) => this.index.set(path, i));
  }

  /** The folder inside the project, or the subcorpus of a text kept elsewhere. */
  place(path: string) {
    const folder = folderInside(this.root, path);
    if (folder || !this.groups.size) return folder;
    for (const group of this.groups.values()) if (group.paths.includes(path)) return group.name;
    return "";
  }

  tools() {
    const selected = selectedProjectSources();
    if (selected.length) return `<span>${plural(selected.length, "text")} selected</span>
      <button class="prep-plain" data-action="remove">Remove from project</button><button class="prep-plain" data-action="clear">Clear selection</button>`
      + (!inBrowser() && selected.every(source => source.kind === "pdf") ? '<button class="prep-plain" data-action="extract">Extract text</button><button class="prep-plain" data-action="handling">PDF handling</button>' : "");
    return search("filter", "Filter by name", this.filter)
      + (this.sources.length > 60 ? `<label class="prep-check"><input type="checkbox" data-field="candidates" ${this.candidates ? "checked" : ""}> Candidates only</label>` : "")
      + `<button class="prep-plain" data-action="add" aria-expanded="${this.add}">Add texts</button>`
      + (this.add ? '<button class="prep-plain" data-action="files">Add files</button><button class="prep-plain" data-action="folder">Add folder</button>' : "");
  }

  /** The texts that the filters let through, by subcorpus, in the order of the screen. */
  private shown(passages: Passages) {
    const groups: [string, { name: string; paths: string[] }][] = this.groups.size ? [...this.groups] : [["", { name: "", paths: [...this.index.keys()] }]];
    const query = this.filter.toLowerCase();
    return groups.map(([key, group], id) => ({ id, key, group,
      paths: group.paths.filter(path => path.toLowerCase().includes(query) && (!this.candidates || hasCandidate(passages, path))) }));
  }

  /** Use the box of a text, of a subcorpus or of the whole list. With `extend`,
   * every text from the box used last to this one is selected. */
  choose(box: string, checked: boolean, extend: boolean, passages: Passages) {
    const shown = this.shown(passages);
    const covered = (name: string) => {
      const [kind, id] = name.split(":");
      return kind === "tick" ? [this.sources[Number(id)].path]
        : shown.filter(entry => kind === "all" || entry.id === Number(id)).flatMap(entry => entry.paths);
    };
    let paths = covered(box);
    if (extend && this.last) {
      const order = shown.flatMap(entry => entry.paths);
      const place = new Map(order.map((path, i) => [path, i]));
      const from = covered(this.last).flatMap(path => place.get(path) ?? []);
      const to = paths.flatMap(path => place.get(path) ?? []);
      if (from.length && to.length) {
        paths = order.slice(Math.min(from[0], to[0]), Math.max(from[from.length - 1], to[to.length - 1]) + 1);
        checked = true;
      }
    }
    this.last = box;
    for (const path of paths) {
      const source = this.sources[this.index.get(path)!];
      if (checked) rememberSelectedProjectSource(source); else forgetSelectedProjectSource(source.id);
    }
  }

  /** A box for many texts: empty, partly or wholly selected. */
  private box(field: string, name: string, paths: string[]) {
    const selected = paths.filter(path => isProjectSourceSelected(this.sources[this.index.get(path)!].id)).length;
    return `<input type="checkbox" data-field="${field}" aria-label="Select ${name}" ${!selected ? "" : selected === paths.length ? "checked" : 'aria-checked="mixed"'}>`;
  }

  render(passages: Passages, current: string, extracting: Set<string>) {
    const shown = this.shown(passages);
    const folded = this.sources.length > 60 && this.groups.size > 1;
    const all = shown.flatMap(entry => entry.paths);
    let html = `<div class="prep-head">${all.length ? this.box("all", "all texts", all) : "<span></span>"}<div><span>Name</span><span class="prep-key"><i class="found"></i> candidate <i class="cut"></i> excluded</span><span>Tokens</span></div></div>`;
    for (const { id, key, group, paths } of shown) {
      if (!paths.length) continue;
      const open = !folded || this.expanded.has(key);
      const limit = this.limits.get(key) ?? 100;
      if (this.groups.size) {
        const tokens = group.paths.reduce((sum, path) => sum + (this.summaries.get(path)?.after ?? 0), 0);
        const found = group.paths.filter(path => hasCandidate(passages, path)).length;
        const cut = group.paths.filter(path => {
          const summary = this.summaries.get(path);
          return summary && (summary.spans.length || summary.before !== summary.after);
        }).length;
        const title = escape(group.name || "Other texts");
        const box = this.box("pack:" + id, title, paths);
        const name = `<b>${title}</b><small>${[
          (paths.length < group.paths.length ? number(paths.length) + " of " : "") + plural(group.paths.length, "text"),
          found && number(found) + " with candidates", cut && number(cut) + " with exclusions",
        ].filter(Boolean).join(", ")}</small>`;
        html += folded ? `<div class="prep-group">${box}<button data-action="fold:${id}" aria-expanded="${open}"><i></i>${name}</button><span>${number(tokens)}</span></div>`
          : `<div class="prep-group">${box}<h3>${name}</h3></div>`;
      }
      if (!open) continue;
      for (const path of paths.slice(0, limit)) {
        const i = this.index.get(path)!;
        const source = this.sources[i];
        const label = escape(this.labels.get(path) ?? source.file_name);
        const summary = this.summaries.get(path);
        // Two per cent of the strip is the narrowest mark that can be seen.
        const bar = (start: number, end: number, kind: "found" | "cut") => {
          const lines = Math.max(summary!.lines, 1);
          const width = Math.max(2, 100 * (end - start + 1) / lines);
          const [y, height] = kind === "cut" ? [3, 10] : [3.75, 8.5];
          return `<rect class="${kind}" x="${Math.min(100 * start / lines, 100 - width)}%" y="${y}" width="${width}%" height="${height}" rx="2"/>`;
        };
        const strip = summary ? `<svg aria-hidden="true"><rect class="track" y="3" width="100%" height="10" rx="3"/>${(passages.byPath.get(path) ?? []).filter(({ item }) => "first" in item || candidate(item)).map(place => bar(place.start, place.end, "found")).join("")}${summary.spans.map(range => bar(range.start, range.end, "cut")).join("")}</svg><span>${number(summary.after)}</span>` : "";
        const checked = isProjectSourceSelected(source.id);
        html += `<div class="prep-source source-row${checked ? " selected" : ""}${path === current ? " current" : ""}"><input type="checkbox" aria-label="Select ${label}" data-field="tick:${i}" ${checked ? "checked" : ""}>
          <button data-action="text:${i}" aria-current="${path === current}"><b class="file-name" title="${escape(path)}">${label}</b>
          ${extracting.has(path) ? "<em>Extracting text</em>" : hasText(source) ? strip || "<small>Updating…</small>" : `<em>${unavailable(source)}</em>`}</button></div>`;
      }
      if (paths.length > limit) html += `<button class="prep-plain" data-action="next:${id}">Show ${Math.min(100, paths.length - limit)} more</button>`;
    }
    return html + (all.length ? "" : `<p class="prep-empty">${!this.sources.length ? "This corpus project has no source files yet." : this.filter ? `No text name contains “${escape(this.filter)}”.` : "No text contains a candidate for exclusion."}</p>`);
  }
}
