import { inBrowser } from "../../../app/surface";
import type { PreparationBlock } from "../../../generated/PreparationBlock";
import type { ProjectSource } from "../../../generated/ProjectSource";
import type { SpeakerLabelPlace } from "../../../generated/SpeakerLabelPlace";
import type { SpeakerLabelPlaces } from "../../../generated/SpeakerLabelPlaces";
import { sourceReasonDescriptions } from "../sources";
import { hasText, type Inspection } from "./inspection";
import { candidate, type Material, type Passages } from "./passages";
import { unavailable, type Texts } from "./texts";
import type { Speakers } from "./speakers";
import { choice, draw, escape, icon, number, plural, search } from "./view";
import { RowHeights } from "./row-heights";

interface Row {
  at: number;
  text: string;
  kind: string;
  label?: string;
  action?: string;
  excluded?: boolean;
  replacement?: string;
  extra?: Note[];
  first?: boolean;
  last?: boolean;
}

interface Note { label: string; action?: string; excluded?: boolean }

export function originalLines(blocks: PreparationBlock[]) {
  return blocks.flatMap(block => block.kind === "changed" ? block.was : block.lines);
}

export class Reader {
  path = "";
  processed = false;
  query = "";
  private blocks: PreparationBlock[] = [];
  private rows: Row[] = [];
  private expanded = new Map<number, number>();
  private hits: { row: number; offset: number }[] = [];
  private cursor = -1;
  private generation = 0;
  private targetLine: number | undefined;
  private from = -1;
  private lineHeight = 24;
  private heights = new RowHeights(0, 24);
  private width = 0;
  private lastEnd = -1;
  private container: HTMLElement;
  private article: HTMLElement;
  private controls: HTMLElement;
  private scroll = 0;
  /** The speaker labels of the open text, by line. */
  private places = new Map<number, SpeakerLabelPlace>();
  private labels: SpeakerLabelPlaces["labels"] = [];
  private speakers: Speakers | null = null;
  /** What the Speakers tab puts above the text. */
  extra: ((path: string) => string) | null = null;
  /** Called after the controls or the lines are drawn. */
  painted: ((container: HTMLElement) => void) | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
    this.controls = container.querySelector("header")!;
    this.article = container.querySelector("article")!;
    this.article.onscroll = () => this.paint();
    new ResizeObserver(() => this.paint(true)).observe(this.article);
  }

  /** Shows in grey the labels that are not counted. */
  show(speakers: Speakers, found: SpeakerLabelPlaces | null) {
    this.speakers = speakers;
    this.labels = found?.labels ?? [];
    this.places = new Map((found?.places ?? []).map(place => [place.line, place]));
    this.paint(true);
  }

  /** The label with the focus, at its first place after the lines on the screen. */
  goToLabel() {
    const focused = this.rows.flatMap((row, index) => {
      const place = this.places.get(row.at);
      return place && this.speakers?.isFocused(this.labels[place.label]) ? [index] : [];
    });
    const first = this.heights.rowAt(this.article.scrollTop);
    if (focused.length) this.jump(focused.find(index => index >= first) ?? focused[0]);
  }

  close() {
    this.path = "";
    this.places = new Map();
    this.targetLine = undefined;
    this.blocks = [];
    this.rows = [];
    this.heights = new RowHeights(0, this.lineHeight);
    this.container.classList.remove("open");
    this.controls.textContent = "No text selected.";
    this.article.replaceChildren();
    this.generation++;
  }

  async open(path: string, inspection: Inspection, texts: Texts, passages: Passages, line?: number, extracting = false) {
    const ticket = ++this.generation;
    const source = texts.sources[texts.index.get(path)!];
    if (!source) return this.close();
    if (this.path !== path) {
      this.targetLine = undefined;
      this.scroll = 0;
      this.query = "";
      this.cursor = -1;
      this.hits = [];
      this.expanded.clear();
      this.places = new Map();
      this.blocks = [];
      this.rows = [];
      this.article.replaceChildren();
    } else this.scroll = this.article.scrollTop;
    this.path = path;
    if (line !== undefined) this.targetLine = line;
    this.container.classList.add("open");
    this.header(source, texts, extracting);
    if (!hasText(source) || extracting) {
      this.blocks = []; this.rows = []; this.article.replaceChildren();
      return;
    }
    // The requested text must use the digest returned by the last queued edit.
    await inspection.settle();
    if (ticket !== this.generation || !inspection.current) return;
    const observation = inspection.observation;
    const current = () => ticket === this.generation && inspection.current
      && observation === inspection.observation;
    let blocks;
    try { blocks = await inspection.blocks(path); }
    catch (error) { if (current()) throw error; return; }
    if (!current()) return;
    this.blocks = blocks;
    this.layout(inspection, passages);
    const target = this.targetLine;
    this.targetLine = undefined;
    if (target !== undefined) this.jump(this.rows.findIndex(row => row.at >= target));
  }

  header(source: ProjectSource, texts: Texts, extracting: boolean) {
    const summary = texts.summaries.get(source.path);
    const facts = [escape(texts.place(source.path))];
    if (summary) facts.push(plural(summary.lines, "line"), plural(summary.before, "token"),
      summary.before === summary.after + summary.speakers ? "" : number(summary.after + summary.speakers) + " retained");
    let html = `<div class="prep-title"><h2>${escape(source.file_name)}</h2><p title="${escape(source.path)}">${facts.filter(Boolean).join(", ")}</p>${
      source.status.endsWith("with_warnings") ? `<p>Extracted with warnings. ${escape(sourceReasonDescriptions(source).join(" "))}</p>` : ""}${icon("close", "Close text")}</div>`;
    if (extracting) html += '<div class="prep-scan"><p>Extracting text</p></div>';
    else if (!hasText(source)) {
      html += `<div class="prep-scan"><p>${unavailable(source)}</p>${!inBrowser() && source.kind === "pdf"
        ? `<button class="primary-btn" data-action="ocr">${source.status === "needs_ocr" ? "Run OCR" : "Extract text"}</button>` : ""}</div>`;
    } else html += `<div class="prep-bar">${choice("View", this.processed ? "processed" : "original", { original: "Original text", processed: "Processed text" })}
      <span class="prep-find">${search("find", "Find in text", this.query)}<small role="status">${this.found()}</small></span>
      ${icon("prev", "Previous")}${icon("forward", "Next")}</div>${this.extra?.(source.path) ?? ""}`;
    draw(this.controls, html);
    this.steps();
    this.painted?.(this.controls);
  }

  private found() {
    return this.query ? this.hits.length ? number(this.hits.length) : "None" : "";
  }

  /** The count of the search, and arrows that can be used only when there is somewhere to go. */
  private steps() {
    const count = this.controls.querySelector("small");
    if (count) count.textContent = this.found();
    this.controls.querySelectorAll<HTMLButtonElement>(".prep-bar .prep-icon").forEach(button => {
      button.disabled = !this.hits.length;
      button.title = button.getAttribute("aria-label") + (this.query ? " occurrence" : " change");
    });
  }

  layout(inspection: Inspection, passages: Passages) {
    const prior = this.rows[this.heights.rowAt(this.article.scrollTop)]?.at;
    const rows: Row[] = [];
    const ranges = inspection.saved.get(this.path) ?? [];
    const here = inspection.projected.get(this.path) ?? [];
    const places = new Map<number, { item: Material; end: number }[]>();
    for (const place of passages.byPath.get(this.path) ?? []) {
      if ("first" in place.item || candidate(place.item) || passages.items[passages.focus] === place.item)
        places.set(place.start, [...places.get(place.start) ?? [], place]);
    }
    let until = -1;
    let active: Material | undefined;
    let rangeIndex = 0;
    for (const block of this.blocks) {
      if (this.processed && block.kind === "cut") continue;
      const changed = block.kind === "changed";
      const lines = changed && !this.processed ? block.was : block.lines;
      for (let i = 0; i < lines.length; i++) {
        const at = block.start + (this.processed && changed ? Math.min(i, Math.max(0, block.was.length - 1)) : i);
        const row: Row = { at, text: lines[i], kind: "kept" };
        if (!this.processed) {
          while (ranges[rangeIndex]?.end < at) rangeIndex++;
          const range = ranges[rangeIndex];
          const explicit = range?.start <= at;
          const starts = places.get(at) ?? [];
          const place = starts[0];
          if (place) { active = place.item; until = Math.max(until, ...starts.map(entry => entry.end)); }
          if (until < at) active = undefined;
          row.kind = block.kind === "cut" ? "cut" : changed ? "changed" : active ? "found" : "kept";
          if (changed) row.replacement = block.lines[i] ?? (i === 0 ? block.lines.join(" ") : "");
          if (place) {
            // The line and the button speak of this place; the choice applies to every text.
            const note = ({ item, end }: typeof place): Note => {
              const id = passages.items.indexOf(item);
              const excluded = here.some(cut => cut.start <= at && cut.end >= end);
              const label = "line" in item ? `Line with ${plural(item.occurrences, "occurrence")} in ${plural(item.texts, "text")}`
                : `${plural(this.printed(at, end), "line")} repeated in ${number(item.texts)} of ${plural(passages.paths.length, "text")}`;
              return { label, excluded, action: (excluded ? "retain:" : "exclude:") + id };
            };
            Object.assign(row, note(place));
            row.extra = starts.slice(1).map(note);
            if (explicit && at === range.start && !starts.some(entry => entry.end === range.end))
              row.extra.push({ label: plural(range.end - at + 1, "line") + ", excluded", action: "restore:" + rangeIndex });
          } else if (explicit && (at === range.start || !active && at === until + 1)) {
            row.label = plural(range.end - at + 1, "line") + ", excluded";
            row.action = "restore:" + rangeIndex;
          } else if ((changed || row.kind === "cut") && !i && !active && !explicit) {
            row.label = plural(lines.length, "line") + ", cleaning rule";
          }
        }
        rows.push(row);
      }
    }
    // A block goes on until its kind changes or another reason begins.
    rows.forEach((row, i) => {
      if (row.kind === "kept") return;
      row.first = rows[i - 1]?.kind !== row.kind || Boolean(row.label);
      row.last = rows[i + 1]?.kind !== row.kind || Boolean(rows[i + 1].label);
    });
    this.rows = rows;
    this.hits = [];
    const query = this.query.toLowerCase();
    const visible: Row[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (query) {
        const text = row.text.toLowerCase();
        for (let j = text.indexOf(query); j >= 0; j = text.indexOf(query, j + query.length)) this.hits.push({ row: i, offset: j });
      } else if (row.label) {
        this.hits.push({ row: visible.length, offset: -1 });
        let end = i + 1;
        while (end < rows.length && !rows[end].label && rows[end].kind === row.kind) end++;
        if (end - i > 14) {
          const shown = Math.min(end - i, 7 + (this.expanded.get(row.at) ?? 0));
          if (shown + 3 < end - i) {
            visible.push(...rows.slice(i, i + shown), { kind: "fold " + row.kind, at: row.at, text: "Show " + plural(Math.min(40, end - i - shown - 3), "more line") });
            i = end - 4;
            continue;
          }
        }
      }
      visible.push(row);
    }
    this.rows = visible;
    this.heights = new RowHeights(visible.length, this.lineHeight);
    this.from = -1; this.lastEnd = -1;
    this.article.id = this.processed ? "processed-text" : "prep-original";
    this.steps();
    this.cursor = -1;
    const anchor = prior === undefined ? -1 : visible.findIndex(row => row.at >= prior);
    this.article.scrollTop = anchor >= 0 ? this.heights.offset(anchor) : this.scroll;
    this.paint(true);
    if (query && this.hits.length) this.step(1);
  }

  /** Lines of the original text with something on them. */
  private printed(start: number, end: number) {
    let count = 0;
    for (const block of this.blocks) {
      if (block.start > end) break;
      const lines = block.kind === "changed" ? block.was : block.lines;
      for (let i = Math.max(0, start - block.start); i < lines.length && block.start + i <= end; i++) if (lines[i].trim()) count++;
    }
    return count;
  }

  expand(at: number) {
    this.scroll = this.article.scrollTop;
    this.expanded.set(at, (this.expanded.get(at) ?? 0) + 40);
  }

  step(direction: number) {
    if (!this.hits.length) return;
    this.cursor = (this.cursor < 0 ? direction > 0 ? 0 : this.hits.length - 1 : (this.cursor + direction + this.hits.length) % this.hits.length);
    this.jump(this.hits[this.cursor].row);
  }

  private jump(index: number) {
    if (index < 0) return;
    this.article.scrollTop = Math.max(0, this.heights.offset(index) - 55);
    this.paint(true);
    this.article.querySelector(`[data-row="${index}"]`)?.scrollIntoView({ block: "center" });
  }

  /** The text of a row with the occurrences of the search. */
  private highlighted(content: string, row: number) {
    const lower = content.toLowerCase(), query = this.query.toLowerCase();
    let start = 0;
    let text = "";
    for (let j = lower.indexOf(query); j >= 0; j = lower.indexOf(query, start)) {
      const hit = this.hits[this.cursor];
      text += escape(content.slice(start, j)) + `<mark class="${hit?.row === row && hit.offset === j ? "current" : ""}">${escape(content.slice(j, j + query.length))}</mark>`;
      start = j + query.length;
    }
    return text + escape(content.slice(start));
  }

  /** The text of a row with its speaker label. In the processed text only unchanged lines have
   * the place of the original. */
  private labelled(row: Row) {
    const place = this.places.get(row.at);
    const label = place && this.labels[place.label];
    if (!place || !label || (this.processed && row.kind !== "kept")) return escape(row.text);
    const kind = [this.speakers?.isChosen(this.path, label) ? "speaker-label" : "",
      this.speakers?.isFocused(label) ? "is-focused" : ""].filter(Boolean).join(" ");
    if (!kind) return escape(row.text);
    return `${escape(row.text.slice(0, place.start))}<span class="${kind}">${escape(row.text.slice(place.start, place.end))}</span>${escape(row.text.slice(place.end))}`;
  }

  private paint(force = false) {
    const el = this.article;
    if (!el.clientHeight || !this.rows.length) {
      if (!this.rows.length) el.replaceChildren();
      return;
    }
    const height = parseFloat(getComputedStyle(el).lineHeight) || 24;
    if (height !== this.lineHeight || el.clientWidth !== this.width) {
      const anchor = this.heights.rowAt(el.scrollTop);
      this.lineHeight = height; this.width = el.clientWidth;
      this.heights = new RowHeights(this.rows.length, height);
      el.scrollTop = this.heights.offset(anchor);
      force = true;
    }
    const anchor = this.heights.rowAt(el.scrollTop);
    const offset = el.scrollTop - this.heights.offset(anchor);
    const from = Math.max(0, Math.floor(anchor / 40) * 40 - 80);
    const end = Math.min(this.rows.length, from + 200 + Math.ceil(el.clientHeight / this.lineHeight));
    if (!force && from === this.from && end === this.lastEnd) return;
    this.from = from; this.lastEnd = end;
    const spacer = (height: number, key: string) => `<svg aria-hidden="true" data-spacer="${key}" height="${Math.max(0, height)}" width="1"></svg>`;
    const body = this.rows.slice(from, end).map((row, i) => {
      if (row.kind.startsWith("fold")) return `<section class="${row.kind}" data-row="${from + i}"><button class="prep-rest" data-action="expand:${row.at}">${row.text}</button></section>`;
      const note = ({ label, action, excluded }: Partial<Note>) => label
        ? `<div class="prep-reason"><span>${excluded ? "<b>Excluded.</b> " : ""}${escape(label)}</span>${action ? `<button data-action="${action}">${action.startsWith("restore") ? "Restore" : action.startsWith("retain") ? "Retain" : "Exclude"}</button>` : ""}</div>` : "";
      const heading = note(row) + (row.extra ?? []).map(note).join("");
      const text = this.query ? this.highlighted(row.text, from + i) : this.labelled(row);
      return `<section class="${row.kind}${row.first ? " first" : ""}${row.last ? " last" : ""}" data-row="${from + i}">${heading}<p class="file-card-body${row.text.trim() ? "" : " blank"}" data-line="${row.at + 1}" title="${escape(row.replacement ?? "")}">${text}</p></section>`;
    }).join("");
    draw(el, spacer(this.heights.offset(from), "before") + body
      + spacer(this.heights.offset(this.rows.length) - this.heights.offset(end), "after"));
    this.painted?.(el);
    let changed = false;
    el.querySelectorAll<HTMLElement>("[data-row]").forEach(node => {
      changed = this.heights.measure(Number(node.dataset.row), node.getBoundingClientRect().height) || changed;
    });
    if (changed) {
      el.querySelector('[data-spacer="before"]')?.setAttribute("height", String(this.heights.offset(from)));
      el.querySelector('[data-spacer="after"]')?.setAttribute("height", String(this.heights.offset(this.rows.length) - this.heights.offset(end)));
      el.scrollTop = this.heights.offset(anchor) + offset;
    }
  }
}
