/** Paged concordances for a query or a selected neighbour or form. */
import type { NgramsLineItem } from "../../../generated/NgramsLineItem";
import type { NgramsLineFilter } from "../../../generated/NgramsLineFilter";
import type { NgramsLinesResult } from "../../../generated/NgramsLinesResult";
import { button, html } from "../corpus/markup";
import { LinePages } from "../search/line-pages";
import { lineColumns } from "../search/line-text";
import type { LineKey } from "../search/asks";
import type { Reading } from "../search/reader";

const PAGE = 24;
export interface LinesOptions {
  title: string;
  multi?: boolean;
  index: number;
  sort: "order" | "left" | "right";
  filter: NgramsLineFilter | null;
  ask(offset: number, limit: number): Promise<NgramsLinesResult>;
  read(item: NgramsLineItem, reading: Reading): void;
  report(message: string): void;
}

export class NgramsLines {
  readonly element: HTMLElement;
  readonly #options: LinesOptions;
  readonly #list = html("div", { class: "ngrams-lines-list corpus-text" });
  readonly #amount = html("small");
  readonly #page = html("p", { class: "ngrams-paging" });
  readonly #pages: LinePages<NgramsLineItem>;
  #offset = 0;
  #generation = 0;

  constructor(options: LinesOptions) {
    this.#options = options;
    this.#pages = new LinePages<NgramsLineItem>({
      size: PAGE,
      ask: async offset => {
        const answer = await options.ask(offset, PAGE);
        return { totalHits: answer.totalLines, offset: answer.offset, rows: answer.rows };
      },
      arrived: () => {},
      failed: options.report,
    });
    this.element = html("section", { class: "ngrams-lines", style: `--ngrams-query:var(--cw-corpus-ngrams-${options.index})` },
      html("h3", {}, options.title, this.#amount), this.#list, this.#page);
  }

  get total() { return this.#pages.total; }
  get index() { return this.#options.index; }
  async show(offset = 0): Promise<void> {
    const generation = ++this.#generation;
    this.#offset = offset;
    this.#list.setAttribute("aria-busy", "true");
    try {
      const result = await this.#options.ask(offset, PAGE);
      if (generation !== this.#generation) return;
      this.#pages.receive({ totalHits: result.totalLines, offset: result.offset, rows: result.rows });
      this.#amount.textContent = `${result.totalLines.toLocaleString("en-GB")} ${result.totalLines === 1 ? "line" : "lines"}`;
      const keys: LineKey[] = this.#options.sort === "right" ? ["right1", "right2", "right3"]
        : this.#options.sort === "left" ? ["left1", "left2", "left3"] : [];
      this.#list.replaceChildren(...result.rows.map((item, index) => {
        const filter = this.#options.filter;
        const style = { keys, caseSensitive: false, words: 0, markedTokens: item.markedTokens,
          filter: filter?.neighbourWord ? { word: filter.neighbourWord, side: filter.after ? "right" as const : "left" as const,
            as: "neighbour" as const, window: filter.wide ? 5 : 1 } : null };
        return button("line lines-grid ngrams-line", [...lineColumns(item.row, style),
          html("span", { class: "is-title", title: this.#options.multi ? `${item.corpusName}, ${item.title}` : item.title },
            this.#options.multi ? item.corpusName : item.title)],
          () => void this.#read(offset + index), { "aria-label": `${item.row.node}, ${this.#options.multi ? item.corpusName+", " : ""}${item.title}` });
      }));
      if (!result.totalLines) this.#list.append(html("p", { class: "ngrams-none" }, "No occurrences."));
      const pager = (label: string, step: number, disabled: boolean): HTMLButtonElement =>
        button("corpus-link", label, () => void this.show(this.#offset + step), { disabled });
      this.#page.hidden = result.totalLines <= PAGE;
      this.#page.replaceChildren(pager("Previous", -PAGE, offset === 0),
        html("span", {}, result.totalLines ? `${offset + 1} to ${Math.min(offset + PAGE, result.totalLines)} of ${result.totalLines.toLocaleString("en-GB")}` : ""),
        pager("Next", PAGE, offset + PAGE >= result.totalLines));
    } catch (error) {
      if (generation === this.#generation) this.#options.report(String(error));
    } finally {
      if (generation === this.#generation) this.#list.removeAttribute("aria-busy");
    }
  }

  async #read(index: number): Promise<void> {
    try {
      const item = await this.#pages.get(index);
      if (!this.element.isConnected) return;
      const page = Math.floor(index / PAGE) * PAGE;
      if (page !== this.#offset) await this.show(page);
      this.#mark(index - page);
      this.#options.read(item, {
        row: item.row, hasPrevious: index > 0, hasNext: index + 1 < (this.#pages.total ?? 0),
        move: step => void this.#read(index + step),
      });
    } catch (error) { this.#options.report(String(error)); }
  }

  /** Marks the line whose text is open. */
  #mark(place: number): void {
    const lines = [...this.#list.children];
    lines.forEach((line, index) => {
      if (index === place) line.setAttribute("aria-current", "true");
      else line.removeAttribute("aria-current");
    });
    lines[place]?.scrollIntoView({ block: "nearest" });
  }

  close(): void {
    this.#generation++;
    this.#pages.close();
  }
}
