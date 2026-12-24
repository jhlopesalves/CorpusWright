import type { RepeatedLine } from "../../../generated/RepeatedLine";
import type { RepeatedPassage } from "../../../generated/RepeatedPassage";
import type { RepeatedPassageReport } from "../../../generated/RepeatedPassageReport";
import { coverage, type Decisions } from "./ranges";
import { escape, number, plural, search, select } from "./view";

export type Material = RepeatedLine | RepeatedPassage;
const kinds = {
  notice: "Notices and imprints", web_boilerplate: "Web boilerplate",
  running_header_footer: "Running headers and footers", page_number: "Page numbers",
  list_item_field: "List items and fields", heading: "Headings", speaker_label: "Speaker labels",
  date_numeral: "Dates and numerals", separator: "Separators", unclassified: "Unclassified",
  sentence_fragment: "Sentence fragments",
};
const positions = { start: "Text-initial", end: "Text-final", inside: "Text-internal" };
export const candidate = (item: Material) => Object.keys(kinds).slice(0, 4).includes(item.kind);
export const title = (item: Material) => "line" in item ? item.line : item.first;
export function criterion(item: Material) {
  return item.reason.replace(/_/g, " ").replace("postal telephone", "postal, telephone")
    .replace(/^url /, "URL ").replace("text initial", "text-initial");
}

export class Passages {
  paths: string[] = [];
  items: Material[] = [];
  byPath = new Map<string, { item: Material; start: number; end: number }[]>();
  minimum = 3;
  query = "";
  position = "";
  group = "";
  order = "words";
  focus = -1;
  open = new Map<string, boolean>();
  limits = new Map<string, number>();
  visible = new Map<string, Material[]>();
  bodies = new Map<Material, string>();

  load(report: RepeatedPassageReport) {
    this.paths = report.texts;
    this.items = [...report.passages, ...report.lines];
    this.focus = -1;
    this.byPath.clear();
    this.bodies.clear();
    for (const item of this.items) {
      for (const { text, start, end } of item.places) {
        const path = this.paths[text];
        if (!this.byPath.has(path)) this.byPath.set(path, []);
        this.byPath.get(path)!.push({ item, start, end });
      }
    }
  }

  tools(groups: Map<string, { name: string }>) {
    const names = Object.fromEntries([...groups].map(([path, group]) => [path || ".", group.name || "Ungrouped"]));
    return search("query", "Filter by content", this.query)
      + select("position", "Position in the text", this.position, { "": "Any position", ...positions })
      + (groups.size ? select("group", "Subcorpus", this.group, { "": "Whole corpus", ...names }) : "")
      + select("order", "Order", this.order, { words: "By tokens", texts: "By texts", times: "By frequency", abc: "Alphabetical" });
  }

  render(saved: Decisions, groupPaths?: Set<string>) {
    this.visible.clear();
    const query = this.query.trim().toLowerCase();
    const narrowed = Boolean(query || groupPaths || this.position);
    const rows = this.items.filter(item => (!this.position || item.place === this.position)
      && (!groupPaths || item.places.some(place => groupPaths.has(this.paths[place.text])))
      && (!query || (this.bodies.get(item) ?? ("line" in item ? item.line : item.first + " " + item.last)).toLowerCase().includes(query)));
    const score = (item: Material) => this.order === "texts" ? item.texts : this.order === "times" ? item.places.length : item.words;
    let result = `<p>Lines recurring in at least <input type="number" min="2" value="${this.minimum}" aria-label="Minimum number of texts" data-field="minimum"> texts, grouped by probable type. The classification is heuristic.</p>`;
    for (const primary of [true, false]) {
      let sections = "";
      for (const [kind, name] of Object.entries(kinds)) {
        const list = rows.filter(item => item.kind === kind);
        if (!list.length || candidate(list[0]) !== primary) continue;
        list.sort((a, b) => Number("line" in a) - Number("line" in b) ||
          (this.order === "abc" ? title(a).localeCompare(title(b)) : score(b) - score(a)));
        this.visible.set(kind, list);
        const count = list.filter(item => coverage(item, this.paths, saved).all).length;
        const passages = list.filter(item => "first" in item).length;
        const lines = list.length - passages;
        const open = this.open.get(kind) ?? ((rows.length <= 60 && kind !== "sentence_fragment") || (narrowed && list.length <= 12));
        const limit = this.limits.get(kind) ?? 12;
        sections += `<div class="prep-group"><button data-action="kind:${kind}" aria-expanded="${open}"><b>${name}</b>
          ${[passages && plural(passages, "passage"), lines && plural(lines, "line")].filter(Boolean).join(", ")}
          ${count ? number(count) + " excluded" : ""}</button>
          <button data-action="bulk:${kind}">${count === list.length ? "Retain" : "Exclude"} all</button>
          <span>${number(list.reduce((n, item) => n + item.words, 0))}</span></div>`;
        if (open) sections += list.slice(0, limit).map(item => this.row(item, saved)).join("")
          + (limit < list.length ? `<button data-action="more:${kind}">Show ${Math.min(50, list.length - limit)} more</button>` : "");
      }
      if (sections) result += `<h3>${primary ? "Candidates for exclusion" : "Other repeated material"}<small>Tokens</small></h3>` + sections;
    }
    return result + (rows.length ? "" : narrowed ? "No repeated lines match these filters." : `No line recurs in ${this.minimum} or more texts.`);
  }

  private row(item: Material, saved: Decisions) {
    const id = this.items.indexOf(item);
    const { all, some, texts } = coverage(item, this.paths, saved);
    const reason = `<small>Criterion: ${criterion(item)}.</small>`;
    if ("line" in item) return `<div class="prep-line"><input type="checkbox" data-field="line:${id}"
      aria-label="Exclude ${escape(item.line)}" aria-checked="${some && !all ? "mixed" : all}" ${all ? "checked" : ""}>
      <button data-action="go:${id}"><q>${escape(item.line)}</q><span>${plural(item.occurrences, "occurrence")}</span>
      <span>${plural(item.texts, "text")}</span>${id === this.focus ? reason : ""}</button></div>`;
    return `<div class="prep-pass"><button data-action="go:${id}"><b>${positions[item.place]} in ${item.texts} of ${this.paths.length} texts</b>
      <q>${escape(item.first)}</q><q>${escape(item.last)}</q><small>${plural(item.lines, "line")}${item.varying ? ", " + item.varying + " variable across texts" : ""}. ${number(item.words)} tokens in total.</small>
      ${candidate(item) || id === this.focus ? reason : ""}${some && !all ? `Excluded in ${texts} of ${item.texts} texts` : ""}</button>
      <div><button data-action="retain:${id}" aria-pressed="${!some}">Retain</button><button data-action="exclude:${id}" aria-pressed="${all}">Exclude</button></div></div>`;
  }
}
