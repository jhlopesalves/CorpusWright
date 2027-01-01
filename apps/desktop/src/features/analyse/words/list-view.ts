import { wordsExport } from "../../result-export/words";
/**
 * One of the four lists of Words: its table, its order, and the row that is open.
 *
 * The view stays as it is while another tab or another screen is open. New rows are added to those
 * that are there, so what holds the focus or the pointer is not made again.
 */
import { GenerationCounter } from "../../../app/generation";
import { dpPair, counted, fileName, rate, whole } from "../corpus/format";
import { button, html, svg } from "../corpus/markup";
import type { Subcorpus } from "../scope/choice";
import {
  askGroups,
  askList,
  askRow,
  listKey,
  type Build,
  type ListQuestion,
  type ListSettings,
  type Order,
  type RowDetail,
  type Unit,
  type WordRow,
} from "./lists";
import { partOfSpeech, rateName, UNIT_HEADS, type RateChoice } from "./names";

/** The size of the figure of the subcorpora, in the units of its own drawing. */
const GROUPS_WIDTH = 96;
const GROUPS_HEIGHT = 26;
/** How long an answer may take before the list says that it is on its way. */
const PATIENCE_MS = 300;

export interface ListActions {
  /** Open Search with a type or a form. */
  search(word: string, caseSensitive: boolean): void;
  /** Open Lemmas with one lemma. */
  openLemma(lemma: string, upos: string): void;
  /** Open Lemmas with one part of speech. */
  openPartOfSpeech(upos: string): void;
  /** Something that the page says about the list has changed. */
  changed(): void;
}

/** What the page says about the list. */
export type ListSummary =
  | { state: "waiting" }
  | { state: "answered"; totalRows: number; shown: number; question: ListQuestion }
  | { state: "invalid" }
  | { state: "failed"; message: string };

interface DrawnRow {
  row: WordRow;
  element: HTMLTableRowElement;
  opener: HTMLButtonElement;
  rate: HTMLElement;
  groups: HTMLElement | null;
  counts: number[] | null;
}

type Heading = { key: Order["key"] | null; name: string; class?: string; note?: string };

export class ListView {
  readonly element: HTMLElement;
  readonly #unit: Unit;
  readonly #build: Build;
  readonly #subcorpora: () => readonly Subcorpus[];
  readonly #actions: ListActions;
  readonly #requests = new GenerationCounter<"words-list">();
  readonly #head = html("tr");
  readonly #body = html("tbody");
  readonly #more: HTMLButtonElement;
  #order: Order = { key: "frequency", direction: "desc" };
  #question: ListQuestion | null = null;
  /** The key of the list that is shown or on its way. */
  #asked: string | null = null;
  #rows: DrawnRow[] = [];
  #documents = 0;
  #summary: ListSummary = { state: "waiting" };
  #per: RateChoice = "none";
  #opened: { drawn: DrawnRow; element: HTMLTableRowElement; detail: RowDetail | null } | null = null;
  #loadingMore = false;
  #splitDrawn = false;

  constructor(
    unit: Unit,
    build: Build,
    subcorpora: () => readonly Subcorpus[],
    actions: ListActions,
  ) {
    this.#unit = unit;
    this.#build = build;
    this.#subcorpora = subcorpora;
    this.#actions = actions;
    this.#more = button("corpus-link words-more", "Show 100 more", () => void this.#askMore(), { hidden: true });
    this.element = html("div", { class: "words-list" },
      html("table", { class: "words-table", "aria-label": UNIT_HEADS[unit] }, html("thead", {}, this.#head), this.#body),
      this.#more);
    this.#head.addEventListener("click", (event) => {
      const key = (event.target as Element).closest<HTMLElement>("[data-order]")?.dataset.order as Order["key"] | undefined;
      if (key) this.#orderBy(key);
    });
    this.#body.addEventListener("click", (event) => this.#click(event.target as Element));
  }

  exportSource() {
    const summary=this.#summary;
    if(summary.state!=="answered"||summary.totalRows===0||!this.#question||listKey(summary.question)!==this.#asked) return null;
    return wordsExport(summary.question,summary.totalRows,this.#build,this.#subcorpora(),this.#per);
  }

  get summary(): ListSummary {
    return this.#summary;
  }

  /** Show the list that these settings and texts give. Nothing is asked when it is there already. */
  show(settings: ListSettings, scope: ListQuestion["scope"], per: RateChoice): void {
    this.#rate(per);
    const question: ListQuestion = { unit: this.#unit, settings: { ...settings }, scope, order: this.#order };
    const key = listKey(question);
    if (key === this.#asked) {
      // The subcorpora can arrive after the list, and bring a column with them.
      if (this.#rows.length > 0 && this.#split !== this.#splitDrawn) {
        this.#replaceRows(this.#rows.map(({ row }) => row));
        void this.#askGroups(this.#rows);
      }
      return;
    }
    this.#asked = key;
    void this.#ask(question);
  }

  /** Ask again for a list that failed, when it is next shown. */
  retry(): void {
    if (this.#summary.state === "failed") this.#asked = null;
  }

  /** The list was scrolled near its end. */
  nearEnd(): void {
    if (!this.#more.hidden) void this.#askMore();
  }

  #orderBy(key: Order["key"]): void {
    const ascending = this.#order.key === key
      ? this.#order.direction === "desc"
      : key === "token" || key === "dispersion";
    this.#order = { key, direction: ascending ? "asc" : "desc" };
    this.#markOrder();
    if (this.#question) this.show(this.#question.settings, this.#question.scope, this.#per);
  }

  async #ask(question: ListQuestion): Promise<void> {
    const request = this.#requests.next();
    this.#question = question;
    const patience = window.setTimeout(() => {
      if (!this.#requests.isCurrent(request)) return;
      this.element.setAttribute("aria-busy", "true");
      this.#tell({ state: "waiting" });
    }, this.#rows.length === 0 ? 0 : PATIENCE_MS);
    try {
      const page = await askList(question, 0, this.#build);
      if (!this.#requests.isCurrent(request)) return;
      // The list is here. The counts by subcorpus may still take a while.
      window.clearTimeout(patience);
      this.element.removeAttribute("aria-busy");
      this.#documents = page.documents;
      this.#replaceRows(page.invalid ? [] : page.rows);
      this.#more.hidden = this.#rows.length >= page.totalRows;
      this.#tell(page.invalid ? { state: "invalid" } : {
        state: "answered", totalRows: page.totalRows, shown: this.#rows.length, question,
      });
      await this.#askGroups(this.#rows);
    } catch (error) {
      if (!this.#requests.isCurrent(request)) return;
      this.#replaceRows([]);
      this.#more.hidden = true;
      this.#tell({ state: "failed", message: messageOf(error) });
    } finally {
      window.clearTimeout(patience);
      if (this.#requests.isCurrent(request)) this.element.removeAttribute("aria-busy");
    }
  }

  async #askMore(): Promise<void> {
    if (this.#loadingMore || this.#summary.state !== "answered" || !this.#question) return;
    const question = this.#question;
    const asked = this.#asked;
    this.#loadingMore = true;
    try {
      const page = await askList(question, this.#rows.length, this.#build);
      if (asked !== this.#asked || this.#summary.state !== "answered") return;
      const held = document.activeElement === this.#more;
      const added = page.rows.map((row) => this.#drawRow(row));
      this.#rows.push(...added);
      this.#body.append(...added.map(({ element }) => element));
      this.#scaleBars();
      this.#more.hidden = page.rows.length === 0 || this.#rows.length >= page.totalRows;
      if (held && this.#more.hidden) added[0]?.opener.focus({ preventScroll: true });
      this.#tell({ ...this.#summary, shown: this.#rows.length });
      await this.#askGroups(added);
    } catch (error) {
      if (asked === this.#asked) this.#tell({ state: "failed", message: messageOf(error) });
    } finally {
      this.#loadingMore = false;
    }
  }

  get #split(): boolean {
    return this.#question?.scope.ids === null && this.#subcorpora().length > 1;
  }

  async #askGroups(rows: readonly DrawnRow[]): Promise<void> {
    if (!this.#split || rows.length === 0) return;
    const question = this.#question!;
    const counts = await askGroups(question, rows.map(({ row }) => row), this.#build).catch(() => null);
    if (counts === null || this.#question !== question) return;
    rows.forEach((drawn, index) => {
      drawn.counts = counts[index];
      this.#drawGroups(drawn);
    });
  }

  #tell(summary: ListSummary): void {
    this.#summary = summary;
    this.#actions.changed();
  }

  #replaceRows(rows: readonly WordRow[]): void {
    const heldRow = this.#rows.findIndex(({ element }) => element.contains(document.activeElement));
    this.#opened = null;
    this.#splitDrawn = this.#split;
    this.#drawHead();
    this.#rows = rows.map((row) => this.#drawRow(row));
    this.#body.replaceChildren(...this.#rows.map(({ element }) => element));
    this.#scaleBars();
    if (heldRow >= 0) this.#rows[Math.min(heldRow, this.#rows.length - 1)]?.opener.focus({ preventScroll: true });
  }

  #headings(): Heading[] {
    return [
      { key: "token", name: UNIT_HEADS[this.#unit] },
      ...(this.#unit === "lemmas" ? [{ key: null, name: "Part of speech", class: "is-wide" }] : []),
      { key: "frequency", name: "Frequency" },
      ...(this.#per === "none" ? [] : [{ key: null, name: rateName(this.#per).replace("per", "Per"), class: "is-number is-wide" }]),
      { key: "range", name: "Texts", class: "is-wide" },
      { key: "dispersion", name: "DP (random mean)", class: "is-wide" },
      ...(this.#split ? [{ key: null, name: "Occurrences by subcorpus", note: "Line: expected from the tokens", class: "is-wide is-groups" }] : []),
    ];
  }

  #drawHead(): void {
    const held = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-order]");
    const key = held && this.#head.contains(held) ? held.dataset.order : null;
    this.#head.replaceChildren(...this.#headings().map((heading) => html("th", { scope: "col", class: heading.class, title: heading.key === "dispersion" ? "Observed DP (mean under random placement at the same frequency and text lengths)" : undefined },
      heading.key === null ? heading.name : html("button", { type: "button", "data-order": heading.key }, heading.name),
      heading.note ? html("small", {}, heading.note) : null)));
    this.#markOrder();
    if (key) this.#head.querySelector<HTMLElement>(`[data-order="${key}"]`)?.focus({ preventScroll: true });
  }

  #markOrder(): void {
    for (const control of this.#head.querySelectorAll<HTMLElement>("[data-order]")) {
      const used = control.dataset.order === this.#order.key;
      control.closest("th")!.setAttribute("aria-sort",
        used ? this.#order.direction === "asc" ? "ascending" : "descending" : "none");
    }
  }

  #drawRow(row: WordRow): DrawnRow {
    const opens = this.#unit !== "types";
    const name = this.#unit === "partsOfSpeech" ? partOfSpeech(row.token) : row.token;
    const opener = html("button", {
      type: "button", class: `words-word${opens ? " is-fold" : ""}${this.#unit === "partsOfSpeech" ? "" : " corpus-text"}`,
      "aria-expanded": opens ? "false" : null,
    }, name, this.#unit === "partsOfSpeech" && name !== row.token ? html("small", {}, row.token) : null);
    const rateCell = html("td", { class: "is-number is-wide" });
    const groups = this.#split ? html("td", { class: "is-wide is-groups" }) : null;
    const bar = html("i");
    bar.style.setProperty("--count", String(row.frequency));
    const dot = html("i");
    dot.style.setProperty("--dp", String(row.dispersion));
    const tone = Math.min(9, Math.max(0, Math.floor(row.dispersion * 10)));
    const element = html("tr", { "data-word": row.token },
      html("td", {}, opener),
      this.#unit === "lemmas" ? html("td", { class: "words-kind is-wide" }, partOfSpeech(row.upos!)) : null,
      html("td", { class: "words-frequency" }, html("span", { class: "words-bar" }, html("span", {}, whole(row.frequency)), bar)),
      html("td", { class: "is-wide" }, `${whole(row.texts)} of ${whole(this.#documents)}`),
      html("td", { class: "is-wide" }, html("span", { class: "words-dispersion" },
        html("span", { class: `words-track is-tone-${tone}`, "aria-hidden": "true" }, dot), dpPair(row.dispersion, row.randomDp))),
      groups);
    const drawn: DrawnRow = { row, element, opener, rate: rateCell, groups, counts: null };
    this.#drawRate(drawn);
    return drawn;
  }

  #scaleBars(): void {
    let most = 1;
    for (const { row } of this.#rows) most = Math.max(most, row.frequency);
    this.#body.style.setProperty("--most", String(most));
  }

  #rate(per: RateChoice): void {
    if (per === this.#per) return;
    this.#per = per;
    if (this.#question === null) return;
    this.#drawHead();
    for (const drawn of this.#rows) {
      this.#drawRate(drawn);
      this.#drawGroups(drawn);
    }
    if (this.#opened) this.#opened.element.querySelector("td")!.colSpan = this.#headings().length;
    if (this.#opened?.detail) this.#drawDetail();
  }

  /** The rate stands after the frequency when one is chosen, and has no cell otherwise. */
  #drawRate({ rate: cell, row, element }: DrawnRow): void {
    if (this.#per === "none") return cell.remove();
    cell.textContent = rate(row.share, Number(this.#per));
    element.querySelector(".words-frequency")!.after(cell);
  }

  /** One bar for each subcorpus, with a line at the occurrences that its tokens would give it. */
  #drawGroups({ groups, counts }: DrawnRow): void {
    if (!groups || !counts) return;
    const subcorpora = this.#subcorpora();
    const tokens = subcorpora.reduce((sum, each) => sum + each.tokens, 0);
    const occurrences = counts.reduce((sum, count) => sum + count, 0);
    if (occurrences === 0) return;
    const expected = subcorpora.map((each) => tokens === 0 ? 0 : occurrences * each.tokens / tokens);
    const most = Math.max(...counts, ...expected);
    const width = GROUPS_WIDTH / counts.length;
    const values = subcorpora.map(({ name, tokens: own }, index) =>
      `${name}: ${counted(counts[index], "occurrence", "occurrences")}, ${expected[index] < 10 ? expected[index].toFixed(1) : whole(expected[index])} expected, ${counted(own, "token", "tokens")}${
        this.#per === "none" || own === 0 ? "" : `, ${rate(counts[index] / own, Number(this.#per))} ${rateName(this.#per)}`}`);
    groups.replaceChildren(html("span", { class: "words-groups", title: values.join("\n") },
      svg("svg", { viewBox: `0 0 ${GROUPS_WIDTH} ${GROUPS_HEIGHT}`, role: "img", "aria-label": values.join("; ") },
        ...counts.flatMap((count, index) => {
          const height = count === 0 ? 0 : Math.max(1, count / most * (GROUPS_HEIGHT - 2));
          const y = GROUPS_HEIGHT - expected[index] / most * (GROUPS_HEIGHT - 2);
          const across = Math.max(1, width - 3);
          return [
            svg("rect", { x: index * width, y: GROUPS_HEIGHT - height, width: across, height }),
            svg("line", { x1: index * width - 0.5, x2: index * width + across + 0.5, y1: y, y2: y }),
          ];
        }))));
  }

  #click(target: Element): void {
    if (target.closest(".words-detail")) return;
    const element = target.closest<HTMLElement>("tr[data-word]");
    const drawn = this.#rows.find((each) => each.element === element);
    if (!drawn) return;
    if (this.#unit === "types") this.#actions.search(drawn.row.token, this.#question!.settings.caseSensitive);
    else if (this.#opened?.drawn === drawn) this.#close();
    else void this.#open(drawn);
  }

  #close(): void {
    if (!this.#opened) return;
    this.#opened.drawn.opener.setAttribute("aria-expanded", "false");
    this.#opened.drawn.element.classList.remove("is-open");
    this.#opened.element.remove();
    this.#opened = null;
  }

  async #open(drawn: DrawnRow): Promise<void> {
    this.#close();
    const element = html("tr", { class: "words-detail" },
      html("td", { colspan: this.#headings().length }, html("p", { class: "corpus-lead", role: "status" }, "Loading")));
    const opened = { drawn, element, detail: null as RowDetail | null };
    this.#opened = opened;
    drawn.opener.setAttribute("aria-expanded", "true");
    drawn.element.classList.add("is-open");
    drawn.element.after(element);
    try {
      opened.detail = await askRow(this.#question!, drawn.row, this.#build);
      if (this.#opened === opened) this.#drawDetail();
    } catch (error) {
      if (this.#opened !== opened) return;
      element.querySelector("td")!.replaceChildren(html("p", { class: "corpus-error", role: "alert" }, messageOf(error)));
    }
  }

  #drawDetail(): void {
    const { drawn, element, detail } = this.#opened!;
    const { forms, totalForms, texts } = detail!;
    const lemmas = this.#unit === "partsOfSpeech";
    const upos = drawn.row.upos;
    const all = texts.documentsWithTerm;
    const per = this.#per;
    const also = per === "none" ? "" : `, and the rate ${rateName(per)}`;
    element.querySelector("td")!.replaceChildren(html("div", { class: "words-detail-parts" },
      html("div", {},
        html("h3", {}, lemmas ? "Lemmas" : "Forms", html("small", {}, whole(totalForms))),
        html("p", { class: "words-forms" }, ...forms.map(({ token, frequency }) =>
          button("words-form", [html("span", { class: "corpus-text" }, token), html("small", {}, whole(frequency))], () => {
            if (lemmas) this.#actions.openLemma(token, upos!);
            else this.#actions.search(token, false);
          }))),
        lemmas ? button("corpus-link", "Full list", () => this.#actions.openPartOfSpeech(upos!))
          : totalForms > forms.length
            ? html("p", { class: "corpus-lead" }, `The ${whole(forms.length)} most frequent are listed.`) : null),
      html("div", {},
        html("h3", {}, "Texts", html("small", {}, whole(all))),
        html("table", { class: "words-texts", "aria-label": "Texts" }, html("tbody", {}, ...texts.items.map((text) => html("tr", {},
          html("td", { class: "corpus-text", title: text.relativePath }, fileName(text.relativePath)),
          html("td", {}, whole(text.count)),
          html("td", {}, counted(text.tokenCount, "token", "tokens")),
          per === "none" ? null : html("td", {}, rate(text.ratePerMillion / 1_000_000, Number(per))))))),
        html("p", { class: "corpus-lead" }, all > texts.items.length
          ? `The five texts with most occurrences, with their tokens${also}.`
          : `Occurrences and tokens of each text${also}.`)),
    ));
  }
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
