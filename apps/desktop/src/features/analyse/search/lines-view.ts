import { linesExport } from "../../result-export/lines";
import type { Subcorpus } from "../scope/choice";
/**
 * The lines of a search: one for each occurrence, with the query on one axis.
 *
 * Above them stand the words beside the query, and the positions that order the lines. The rows in
 * view are the only ones in the document, whatever the number of lines.
 */
import type { ConcordanceNeighbour, ConcordanceProfile, ConcordanceResult, ConcordanceRow } from "../ipc";
import { counted, fileName, textTitle, whole } from "../corpus/format";
import { button, html } from "../corpus/markup";
import { measureWith } from "../corpus/save-figure";
import { picker, segments, type Field } from "../fields";
import { VirtualRows } from "../virtual-rows";
import { LINES_PER_PAGE, type LineFilter, type LineKey, type SearchAnswers } from "./asks";
import { LinePages } from "./line-pages";
import { lineColumns, nodeText, wordAt, type LineStyle } from "./line-text";
import type { Reading } from "./reader";

type Words = "0" | "3" | "5" | "10" | "15";
type Preset = "left" | "right" | "corpus";

const PLACES: ReadonlyArray<readonly [LineKey, string, string]> = [
  ["left3", "3L", "third word on the left"],
  ["left2", "2L", "second word on the left"],
  ["left1", "1L", "first word on the left"],
  ["node", "Node", "node"],
  ["right1", "1R", "first word on the right"],
  ["right2", "2R", "second word on the right"],
  ["right3", "3R", "third word on the right"],
];
const PRESETS: Record<Preset, readonly LineKey[]> = {
  left: ["left1", "left2", "left3"], right: ["right1", "right2", "right3"], corpus: [],
};
const CONTEXTS: ReadonlyArray<readonly [Words, string]> = [
  ["0", "full width"], ["3", "3 words"], ["5", "5 words"], ["10", "10 words"], ["15", "15 words"],
];
const ROW = 32;
const NODE = { least: 64, most: 280 };

/** The settings of the lines last while the project is open. */
export interface LineSettings {
  keys: readonly LineKey[];
  words: Words;
}
export const initialLines = (): LineSettings => ({ keys: PRESETS.right, words: "0" });

export interface LinesHost {
  /** Show the text of a line beside the lines. */
  read(reading: Reading): void;
  /** The text beside the lines no longer belongs to one of them. */
  closeReader(): void;
  failed(message: string): void;
  textScale(): number;
}

export class LinesView {
  readonly element: HTMLElement;
  readonly tools: HTMLElement[];
  readonly #settings: LineSettings;
  readonly #host: LinesHost;
  readonly #beside: Record<"left" | "right", HTMLElement> = {
    left: html("div", { class: "is-left", role: "group", "aria-label": "Left context" }),
    right: html("div", { class: "is-right", role: "group", "aria-label": "Right context" }),
  };
  readonly #places: Map<LineKey, HTMLButtonElement>;
  readonly #textPlace: HTMLButtonElement;
  readonly #list = html("div", { class: "lines-list corpus-text", role: "listbox", tabindex: 0, "aria-label": "Concordance lines" });
  readonly #rows: VirtualRows;
  readonly #filterText = html("span");
  readonly #filterField: HTMLElement;
  readonly #preset: Field<Preset | null>;
  #answers: SearchAnswers | null = null;
  #profile: ConcordanceProfile | null = null;
  #filter: LineFilter | null = null;
  #pages: LinePages | null = null;
  #picked: number | null = null;
  /** The line to read once the lines are there. */
  #wanted: number | null = null;
  #node = 0;

  constructor(settings: LineSettings, host: LinesHost) {
    this.#settings = settings;
    this.#host = host;
    this.#places = new Map(PLACES.map(([key, name]) => [key, button("lines-place", name, () => this.#toggleKey(key))]));
    this.#textPlace = button("lines-place", "Text", () => this.#order([]), { title: "Corpus order", "aria-label": "Corpus order" });
    const place = (from: number, to: number): HTMLElement[] => PLACES.slice(from, to).map(([key]) => this.#places.get(key)!);
    this.#rows = new VirtualRows(this.#list, {
      draw: (index) => this.#row(index),
      moved: (first, end) => this.#pages?.want(first, end),
    });
    this.element = html("div", { class: "search-lines" },
      html("div", { class: "lines-beside corpus-text lines-grid" }, this.#beside.left, html("span"), this.#beside.right, html("span")),
      html("div", { class: "lines-places lines-grid", role: "group", "aria-label": "Sort by position" },
        html("div", { class: "is-left" }, ...place(0, 3)),
        html("div", { class: "is-node" }, ...place(3, 4)),
        html("div", { class: "is-right" }, ...place(4, 7)),
        html("div", { class: "is-title" }, this.#textPlace)),
      this.#list);
    this.#filterField = html("span", { class: "lines-filter", hidden: true }, this.#filterText,
      button("corpus-link", "Clear filter", () => this.filterBy(null)));
    this.#preset = segments<Preset>("Sort", [["left", "Left context"], ["right", "Right context"], ["corpus", "Corpus order"]],
      null, (preset) => this.#order(PRESETS[preset]));
    this.tools = [
      this.#filterField,
      picker("Context", CONTEXTS, settings.words, (words) => {
        settings.words = words;
        this.#rows.redraw();
      }).element,
      html("span", { class: "lines-sort" }, "Sort"),
      this.#preset.element,
    ];
    this.#list.addEventListener("click", (event) => {
      const row = (event.target as Element).closest<HTMLElement>("[data-line]");
      if (row) this.#pick(Number(row.dataset.line));
    });
    this.#list.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      this.#pick(this.#picked ?? this.#rows.first);
    });
    new ResizeObserver(() => {
      this.#rows.resize();
      this.#fitNeighbours();
    }).observe(this.#list);
  }

  /** How the lines are asked for first, together with the search itself. */
  get keys(): readonly LineKey[] {
    return this.#settings.keys;
  }

  /** Show the lines of a new search. Its first page comes with it, when the order is still the same. */
  show(answers: SearchAnswers, first: ConcordanceResult, profile: ConcordanceProfile): void {
    this.#answers = answers;
    this.#profile = profile;
    this.#filter = null;
    this.#node = 0;
    this.#drawNeighbours();
    const same = first.sortKeys.filter((key) => key !== "filePosition").join() === this.keys.join();
    this.#open(same ? first : null);
  }

  /** Leave only the lines with a word, or show them all again. */
  filterBy(filter: LineFilter | null): void {
    this.#filter = filter;
    if (filter && filter.side !== "both" && filter.as === "neighbour") this.#settings.keys = PRESETS[filter.side];
    this.#open(null);
    this.#fitNeighbours();
  }

  exportSource(groups:readonly Subcorpus[],version:number) {
    const total=this.#pages?.total;
    if(!this.#answers||!total||this.#list.hasAttribute("aria-busy"))return null;
    return linesExport(this.#answers,[...this.keys],this.#filter,total,groups,version);
  }

  /** The tab is shown again. */
  resume(): void {
    this.#rows.resize();
    this.#fitNeighbours();
  }

  /** The text size or the typeface changed. The first line in view stays the first. */
  restyle(): void {
    const total = this.#pages?.total;
    if (!total) return;
    const { first } = this.#rows;
    this.#node = 0;
    this.#rows.show(total, this.#rowHeight, first * this.#rowHeight);
    this.#arrived(Math.max(0, first - LINES_PER_PAGE), Math.min(total, first + LINES_PER_PAGE));
  }

  get #rowHeight(): number {
    return Math.round(ROW * this.#host.textScale());
  }

  focus(): void {
    this.#list.focus({ preventScroll: true });
  }

  /** Read the next line or the one before. Without a line open, the first in view. */
  step(by: 1 | -1): void {
    this.#pick(this.#picked === null ? this.#rows.first : this.#picked + by);
  }

  /** Read one line as soon as the lines are there, by its place in the present order. */
  pickWhenRead(index: number): void {
    if (this.#list.hasAttribute("aria-busy")) this.#wanted = index;
    else this.#pick(index);
  }

  /** The text beside the lines was closed. */
  release(): void {
    const picked = this.#picked;
    this.#picked = null;
    if (picked !== null) this.#mark(picked);
  }

  #toggleKey(key: LineKey): void {
    const { keys } = this.#settings;
    this.#order(keys.includes(key) ? keys.filter((each) => each !== key) : keys.length === 3 ? [key] : [...keys, key]);
  }

  #order(keys: readonly LineKey[]): void {
    if (keys.join() === this.keys.join()) return;
    this.#settings.keys = keys;
    this.#open(null);
  }

  /** Read the lines from the start in the present order. */
  #open(first: ConcordanceResult | null): void {
    const answers = this.#answers;
    if (!answers) return;
    const filter = this.#filter;
    const keys = this.keys;
    this.#pages?.close();
    this.#picked = null;
    this.#wanted = null;
    this.#host.closeReader();
    this.#drawOrder();
    this.#drawFilter(null);
    let waiting = true;
    const pages = new LinePages({
      size: LINES_PER_PAGE,
      ask: (offset) => answers.lines(keys, filter, offset),
      arrived: (from, end) => {
        if (waiting) {
          waiting = false;
          this.#begin(pages.total!);
        }
        this.#arrived(from, end);
      },
      failed: (message) => {
        this.#list.removeAttribute("aria-busy");
        this.#host.failed(message);
      },
    });
    this.#pages = pages;
    // The former lines are left faint until the first of the new ones arrive.
    this.#list.setAttribute("aria-busy", "true");
    if (first) pages.receive(first);
    else pages.want(0, 1);
  }

  #begin(total: number): void {
    this.#list.removeAttribute("aria-busy");
    this.#drawFilter(total);
    this.#rows.show(total, this.#rowHeight, 0);
    const wanted = this.#wanted;
    this.#wanted = null;
    if (wanted !== null) this.#pick(wanted);
  }

  #arrived(first: number, end: number): void {
    const style = getComputedStyle(this.#list);
    const measure = measureWith(style.fontFamily, 500);
    const size = parseFloat(style.fontSize) || 18;
    let widest = 0;
    for (let index = first; index < end; index += 1) {
      const row = this.#pages!.peek(index);
      if (row) widest = Math.max(widest, measure(nodeText(row), size));
    }
    const scale = this.#host.textScale();
    const node = Math.max(NODE.least * scale, Math.min(NODE.most * scale, Math.ceil(widest) + 18));
    if (node > this.#node) {
      this.#node = node;
      this.element.style.setProperty("--node", `${node}px`);
      this.#fitNeighbours();
    }
    // Where a group begins depends on the lines on both sides, so the two at the edges are written again.
    for (let index = Math.max(0, first - 1); index < end + 1; index += 1) {
      const row = this.#rows.row(index);
      if (row) this.#fill(row, index);
    }
  }

  #row(index: number): HTMLElement {
    const row = html("div", {
      class: "line lines-grid", role: "option", id: `line-${index}`, "data-line": index,
      "aria-setsize": this.#pages?.total ?? null, "aria-posinset": index + 1,
    });
    this.#fill(row, index);
    return row;
  }

  #fill(element: HTMLElement, index: number): void {
    const line = this.#pages?.peek(index);
    const picked = index === this.#picked;
    element.setAttribute("aria-selected", String(picked));
    element.classList.toggle("is-picked", picked);
    if (!line) return;
    const style: LineStyle = {
      keys: this.keys, filter: this.#filter,
      caseSensitive: this.#answers!.question.caseSensitive, words: Number(this.#settings.words),
    };
    element.classList.toggle("begins-group", this.#beginsGroup(index));
    element.replaceChildren(...lineColumns(line, style),
      html("span", { class: "is-title", title: textTitle(line.sourcePath, line.displayName) }, textTitle(line.sourcePath, fileName(line.displayName))));
  }

  /** Whether a run of lines with the same first key begins here, or ended on the line before. */
  #beginsGroup(index: number): boolean {
    const [key] = this.keys;
    if (!key || index === 0) return false;
    const { caseSensitive } = this.#answers!.question;
    const word = (at: number): string | null => {
      const row = this.#pages!.peek(at);
      return row && wordAt(row, key, caseSensitive);
    };
    const here = word(index);
    const before = word(index - 1);
    return here !== null && before !== null && here !== before
      && (here === word(index + 1) || (index > 1 && before === word(index - 2)));
  }

  #mark(index: number): void {
    const row = this.#rows.row(index);
    if (row) this.#fill(row, index);
    if (this.#picked === null) this.#list.removeAttribute("aria-activedescendant");
    else this.#list.setAttribute("aria-activedescendant", `line-${this.#picked}`);
  }

  #pick(index: number): void {
    const pages = this.#pages;
    const total = pages?.total ?? 0;
    if (!pages || index < 0 || index >= total) return;
    const former = this.#picked;
    this.#picked = index;
    this.#rows.reveal(index);
    if (former !== null) this.#mark(former);
    this.#mark(index);
    pages.get(index).then((row: ConcordanceRow) => {
      if (this.#pages !== pages || this.#picked !== index) return;
      this.#host.read({
        row, hasPrevious: index > 0, hasNext: index < total - 1, move: (step) => this.#pick(index + step),
      });
    }, () => { /* The page reports it. */ });
  }

  #drawOrder(): void {
    const { keys } = this.#settings;
    for (const [key, name, spoken] of PLACES) {
      const control = this.#places.get(key)!;
      const place = keys.indexOf(key);
      control.setAttribute("aria-pressed", String(place >= 0));
      if (place >= 0) control.dataset.key = String(place + 1);
      else delete control.dataset.key;
      control.setAttribute("aria-label", place >= 0 ? `Sort key ${place + 1}: ${spoken}` : spoken);
      control.title = spoken[0].toUpperCase() + spoken.slice(1);
      control.replaceChildren(name, ...(place >= 0 ? [html("b", {}, String(place + 1))] : []));
    }
    this.#textPlace.setAttribute("aria-pressed", String(keys.length === 0));
    this.#preset.set((Object.keys(PRESETS) as Preset[]).find((preset) => PRESETS[preset].join() === keys.join()) ?? null);
  }

  #drawFilter(total: number | null): void {
    const filter = this.#filter;
    this.#filterField.hidden = filter === null;
    if (filter) {
      const name = filter.as === "collocate" ? "Collocate" : filter.side === "left" ? "Left neighbour" : "Right neighbour";
      this.#filterText.replaceChildren(`${name}: `, html("b", { class: "corpus-text" }, filter.word),
        total === null ? "" : `, ${counted(total, "line", "lines")}`);
    }
    for (const side of ["left", "right"] as const) {
      for (const each of this.#beside[side].children) {
        const pressed = filter?.as === "neighbour" && filter.side === side && filter.word === (each as HTMLElement).dataset.word;
        each.setAttribute("aria-pressed", String(pressed));
      }
    }
  }

  #drawNeighbours(): void {
    const { totalHits } = this.#profile!;
    const chips = (words: readonly ConcordanceNeighbour[], side: "left" | "right"): HTMLElement[] => words
      .filter(({ count }) => count > 1 || totalHits < 40)
      .map(({ token, count }) => button("lines-neighbour", [token, html("small", {}, whole(count))], () => {
        const chosen = this.#filter?.as === "neighbour" && this.#filter.side === side && this.#filter.word === token;
        this.filterBy(chosen ? null : { word: token, side, window: 1, as: "neighbour" });
      }, { "data-word": token, "aria-pressed": "false", "aria-label": `${token}, ${counted(count, "occurrence", "occurrences")}` }));
    this.#beside.left.replaceChildren(...chips(this.#profile!.left, "left"));
    this.#beside.right.replaceChildren(...chips(this.#profile!.right, "right"));
    this.#fitNeighbours();
  }

  /** The words beside the query stand on one line. Those without room there are taken off it. */
  #fitNeighbours(): void {
    for (const side of Object.values(this.#beside)) {
      const words = [...side.children] as HTMLElement[];
      for (const word of words) word.hidden = false;
      const top = words[0]?.offsetTop ?? 0;
      const beyond = words.map((word) => word.offsetTop > top);
      words.forEach((word, index) => { word.hidden = beyond[index]; });
    }
  }
}
