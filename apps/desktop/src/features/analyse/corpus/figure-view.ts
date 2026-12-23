/** One figure of the profile, with its controls, its points and the table of its texts. */
import { nearestPoint, type Drawing, type DrawSize, type Interval } from "./figures";
import { button, html, svg } from "./markup";
import { PointExplorer, stepAlong } from "./points";
import { figureFile, saveFigure } from "./save-figure";
import type { TextsTable } from "./texts-table";

export interface FigureHost {
  /** Entry of the method that explains the figure. */
  openMethod(term: string, from: HTMLElement): void;
  openWord(word: string): void;
  openText(sourcePath: string): Promise<boolean>;
  announce(text: string): void;
  /** Identifier of the instructions for the keyboard. */
  keysId: string;
  textScale(): number;
}

export interface FigureOptions {
  id: string;
  title: string;
  term: string;
  caption: () => string;
  /** Controls between the title and the buttons. */
  tools?: HTMLElement;
  table?: TextsTable;
  /** Draw at a size, or return null while the answer is on its way. */
  draw(size: DrawSize, chosen: Interval | null): Drawing | null;
}

export class FigureView {
  readonly element: HTMLElement;
  readonly #options: FigureOptions;
  readonly #host: FigureHost;
  readonly #plot = html("div", { class: "corpus-plot-area" });
  readonly #svg: SVGSVGElement;
  readonly #caption = html("figcaption");
  readonly #points: PointExplorer;
  #drawing: Drawing | null = null;
  #chosen: Interval | null = null;
  #width = 0;

  constructor(options: FigureOptions, host: FigureHost) {
    this.#options = options;
    this.#host = host;
    this.#svg = svg("svg", {
      class: "corpus-plot", role: "group", tabindex: 0, "aria-label": options.title, "aria-describedby": host.keysId,
    });
    this.#plot.append(this.#svg);
    this.element = html("figure", { class: "corpus-figure", "data-figure": options.id },
      html("header", {}, html("h4", {}, options.title), options.tools, this.#buttons()),
      this.#plot,
      this.#caption,
      options.table?.element,
    );
    this.#points = new PointExplorer({
      target: this.#svg,
      plot: this.#plot,
      count: () => this.#drawing?.points.length ?? 0,
      point: (index) => this.#drawing!.points[index],
      nearest: (x, y) => nearestPoint(this.#drawing?.points ?? [], x, y),
      step: (from, key) => stepAlong(from, key, this.#drawing?.points.length ?? 0),
      openWord: (word) => host.openWord(word),
      announce: (text) => host.announce(text),
      onChoose: (index) => this.#choose(index),
    });
  }

  get drawing(): Drawing | null {
    return this.#drawing;
  }

  /** Draw the figure if its width changed, or again whatever its width. */
  draw(again = false): void {
    const width = this.#plot.clientWidth;
    if (width === 0 || (!again && width === this.#width)) return;
    const drawn = this.#options.draw({ width, scale: this.#host.textScale() }, this.#chosen);
    this.#caption.textContent = this.#options.caption();
    if (!drawn) return;
    this.#width = width;
    this.#drawing = drawn;
    this.element.classList.remove("is-waiting");
    this.#svg.setAttribute("viewBox", `0 0 ${drawn.width} ${drawn.height}`);
    this.#svg.setAttribute("height", String(drawn.height));
    this.#svg.replaceChildren(...drawn.marks);
    this.#points.refresh();
  }

  /** Draw another view of the same answer. Its points are not those of the view before. */
  changeView(): void {
    this.#points.release();
    this.draw(true);
  }

  /** Release the point that is kept open. Return false when there is none. */
  release(): boolean {
    if (this.#points.pinned === null) return false;
    this.#points.choose(null);
    return true;
  }

  /** Called by the table when its filter is cleared there. */
  clearInterval(): void {
    this.#chosen = null;
    this.#points.release();
    this.draw(true);
  }

  fail(message: string): void {
    this.element.classList.remove("is-waiting");
    this.#plot.replaceChildren(html("p", { class: "corpus-error", role: "alert" }, message));
  }

  wait(): this {
    this.element.classList.add("is-waiting");
    return this;
  }

  file(): string | null {
    return this.#drawing && figureFile(
      this.#plot, this.#drawing, { title: this.#options.title, caption: this.#options.caption() }, this.#host.textScale(),
    );
  }

  #choose(index: number | null): void {
    const { table } = this.#options;
    if (!table) return;
    const interval = index === null ? null : this.#drawing?.points[index].interval ?? null;
    if (interval === null && this.#chosen === null) return;
    this.#chosen = interval;
    table.filter(interval);
    this.#syncTexts();
    this.draw(true);
  }

  #texts: HTMLButtonElement | null = null;

  #syncTexts(): void {
    this.#texts?.setAttribute("aria-expanded", String(this.#options.table?.isOpen === true));
  }

  #buttons(): HTMLElement {
    const { title, term, table } = this.#options;
    if (table) {
      this.#texts = button("corpus-link", "Texts", () => {
        table.toggle();
        this.#syncTexts();
      }, { "aria-expanded": "false", "aria-label": `Texts: ${title}` });
    }
    const method = button("corpus-link", "Method", () => this.#host.openMethod(term, method), {
      "data-term": term, "aria-expanded": "false", "aria-label": `Method: ${title}`,
    });
    const save = button("corpus-link", "Save SVG", () => {
      if (this.#drawing) void saveFigure(title, () => this.file()!);
    }, { "aria-label": `Save SVG: ${title}` });
    return html("span", { class: "corpus-figure-buttons" }, this.#texts, save, method);
  }
}
