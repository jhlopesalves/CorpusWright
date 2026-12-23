/**
 * The texts behind a figure: a table in pages, in the order of the value that the figure shows.
 *
 * Choosing a bar of the histogram leaves only the texts of that bar. The name of a text opens it.
 */
import { GenerationCounter } from "../../../app/generation";
import type {
  OverviewDistributionEvidencePage,
  OverviewDistributionEvidenceQuery,
  OverviewDistributionMetric,
} from "../ipc";
import type { Interval } from "./figures";
import { fileName, texts, whole } from "./format";
import { button, html } from "./markup";

const ROWS = 20;

export interface TextsTableOptions {
  metric: OverviewDistributionMetric;
  title: string;
  page(query: OverviewDistributionEvidenceQuery): Promise<OverviewDistributionEvidencePage>;
  /** The subcorpus of a text, or null when the corpus has none. */
  subcorpus(documentId: number): string | null;
  hasSubcorpora(): boolean;
  /** The whole path of a text, or null while it is not known. */
  sourcePath(documentId: number): string | null;
  /** Show a text. False when the project no longer has it. */
  open(sourcePath: string): Promise<boolean>;
  /** Called when the reader clears the filter here. */
  onClear(): void;
}

export class TextsTable {
  readonly element = html("div", { class: "corpus-texts", hidden: true });
  readonly #options: TextsTableOptions;
  readonly #requests = new GenerationCounter<"corpus-texts">();
  readonly #filterText = html("span");
  readonly #filter: HTMLElement;
  readonly #head = html("tr");
  readonly #body = html("tbody");
  readonly #sort: HTMLButtonElement;
  readonly #status = html("span", { role: "status" });
  readonly #previous: HTMLButtonElement;
  readonly #next: HTMLButtonElement;
  #interval: Interval | null = null;
  #descending = true;
  #offset = 0;
  #page: OverviewDistributionEvidencePage | null = null;

  constructor(options: TextsTableOptions) {
    this.#options = options;
    this.#filter = html("p", { class: "corpus-texts-filter", hidden: true }, this.#filterText,
      button("corpus-link", "Clear filter", () => {
        this.filter(null);
        options.onClear();
      }));
    this.#sort = button("corpus-sort", options.metric === "mattr" ? "MATTR" : "Tokens", () => {
      this.#descending = !this.#descending;
      this.#offset = 0;
      void this.#load();
    });
    this.#previous = button("corpus-link", "Previous", () => this.#turn(-1));
    this.#next = button("corpus-link", "Next", () => this.#turn(1));
    this.element.append(
      this.#filter,
      html("table", { "aria-label": `Texts: ${options.title}` }, html("thead", {}, this.#head), this.#body),
      html("p", { class: "corpus-texts-pages" }, this.#status, this.#previous, this.#next),
    );
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  toggle(open = !this.isOpen): void {
    this.element.hidden = !open;
    if (open && !this.#page) void this.#load();
  }

  /** Leave only the texts of an interval, or all of them again. */
  filter(interval: Interval | null): void {
    if (interval === this.#interval) return;
    this.#interval = interval;
    this.#offset = 0;
    this.#page = null;
    if (interval) this.element.hidden = false;
    if (this.isOpen) void this.#load();
  }

  /** Draw the rows again, when the subcorpora or the paths arrive after them. */
  refresh(): void {
    if (this.#page) this.#draw(this.#page);
  }

  #turn(pages: number): void {
    const offset = this.#offset + pages * ROWS;
    if (offset < 0 || offset >= (this.#page?.totalMatchingDocuments ?? 0)) return;
    this.#offset = offset;
    void this.#load();
  }

  async #load(): Promise<void> {
    const request = this.#requests.next();
    const interval = this.#interval;
    try {
      const page = await this.#options.page({
        metric: this.#options.metric,
        lowerBound: !interval || interval.first ? null : interval.lower,
        upperBound: !interval || interval.last ? null : interval.upper,
        lowerInclusive: true,
        upperInclusive: false,
        descending: this.#descending,
        offset: this.#offset,
        limit: ROWS,
      });
      if (this.#requests.isCurrent(request)) this.#draw(page);
    } catch (error) {
      if (this.#requests.isCurrent(request)) this.#status.textContent = `${error}`;
    }
  }

  #draw(page: OverviewDistributionEvidencePage): void {
    const { metric, subcorpus, hasSubcorpora } = this.#options;
    const interval = this.#interval;
    this.#page = page;
    this.#filter.hidden = interval === null;
    this.#filterText.textContent = interval ? `${interval.label}, ${texts(page.totalMatchingDocuments)}` : "";

    const grouped = hasSubcorpora();
    const sorted = html("th", {
      scope: "col", class: "is-number", "aria-sort": this.#descending ? "descending" : "ascending",
    }, this.#sort);
    this.#head.replaceChildren(
      html("th", { scope: "col" }, "Text"),
      ...(grouped ? [html("th", { scope: "col" }, "Subcorpus")] : []),
      ...(metric === "mattr" ? [html("th", { scope: "col", class: "is-number" }, "Tokens")] : []),
      sorted,
    );
    this.#body.replaceChildren(...page.items.map((row) => html("tr", {},
      html("td", { class: "corpus-text-name", title: row.relativePath }, this.#name(row)),
      ...(grouped ? [html("td", {}, subcorpus(row.documentId) ?? "")] : []),
      html("td", { class: "is-number" }, whole(Number(row.tokenCount))),
      ...(metric === "mattr" ? [html("td", { class: "is-number" }, row.metricValue.toFixed(3))] : []),
    )));

    const last = page.offset + page.items.length;
    const total = page.totalMatchingDocuments;
    this.#status.textContent = total === 0
      ? texts(0)
      : `${whole(page.offset + 1)} to ${whole(last)} of ${texts(total)}`;
    this.#turnable(this.#previous, page.offset > 0);
    this.#turnable(this.#next, last < total);
  }

  #name({ documentId, relativePath }: OverviewDistributionEvidencePage["items"][number]): HTMLElement | string {
    const name = fileName(relativePath);
    const sourcePath = this.#options.sourcePath(documentId);
    return sourcePath === null ? name
      : button("corpus-open-text", name, () => void this.#open(name, sourcePath), { "aria-label": `Open ${name}` });
  }

  async #open(name: string, sourcePath: string): Promise<void> {
    try {
      if (!await this.#options.open(sourcePath)) {
        this.#status.textContent = `${name} is no longer in the project.`;
      }
    } catch (error) {
      this.#status.textContent = `${error}`;
    }
  }

  /** A button that leads nowhere stays in place, so that the focus is not lost. */
  #turnable(control: HTMLButtonElement, possible: boolean): void {
    control.setAttribute("aria-disabled", String(!possible));
    control.classList.toggle("is-idle", !possible);
  }
}
