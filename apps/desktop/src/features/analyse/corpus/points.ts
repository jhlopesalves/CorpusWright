/**
 * The points of a figure, by pointer and by keyboard.
 *
 * Pointing at a point shows its information. Choosing it, with a click or with Enter, keeps the
 * information open until it is chosen again or Escape is pressed. The figures and the map share this.
 */
import { button, html } from "./markup";

export interface PlotPoint {
  x: number;
  y: number;
  /** A word of the corpus. Kept open, the information offers it as a way into Search. */
  word?: string;
  lines: string[];
  /** The information as one sentence, where its lines do not read as a list. */
  spoken?: string;
  /** The point is a whole row, so nothing marks its position. */
  row?: boolean;
}

export interface PointSource {
  /** The element that receives the pointer and the keyboard. */
  target: HTMLElement | SVGElement;
  /** The positioned element around it. The information is written inside. */
  plot: HTMLElement;
  count(): number;
  point(index: number): PlotPoint;
  /** The point under a position in the plot. */
  nearest(x: number, y: number): number | null;
  /** The point that a key leads to. */
  step(from: number, key: string): number | null;
  openWord(word: string): void;
  announce(text: string): void;
  /** False when choosing a point does something else than keeping its information open. */
  holds?: boolean;
  /** Called when the reader keeps a point open or releases it. */
  onChoose?(index: number | null): void;
}

const STEP_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

export function pointText(point: PlotPoint): string {
  return point.spoken ?? [point.word, ...point.lines].filter(Boolean).join(", ");
}

/** One step along a list of points, or to either end. */
export function stepAlong(from: number, key: string, count: number): number | null {
  switch (key) {
    case "ArrowLeft":
    case "ArrowUp": return Math.max(0, from - 1);
    case "ArrowRight":
    case "ArrowDown": return Math.min(count - 1, from + 1);
    case "Home": return 0;
    case "End": return count - 1;
    default: return null;
  }
}

export class PointExplorer {
  readonly #source: PointSource;
  readonly #tip = html("div", { class: "corpus-tip", hidden: true });
  readonly #ring = html("i", { class: "corpus-ring", hidden: true, "aria-hidden": "true" });
  #shown: number | null = null;
  #pinned: number | null = null;
  #pointerDown = false;

  constructor(source: PointSource) {
    this.#source = source;
    source.plot.append(this.#ring, this.#tip);
    const target = source.target as HTMLElement;
    target.addEventListener("pointermove", (event) => {
      if (this.#pinned === null) this.#show(this.#under(event));
    });
    target.addEventListener("pointerleave", () => {
      if (this.#pinned === null) this.#show(null);
    });
    target.addEventListener("pointerdown", () => { this.#pointerDown = true; });
    target.addEventListener("click", (event) => {
      this.#pointerDown = false;
      const index = this.#under(event);
      if (index !== null) this.choose(index);
      else if (this.#pinned !== null || source.holds === false) this.choose(null);
    });
    target.addEventListener("focus", () => {
      // A click also gives focus. Only the keyboard needs a first point.
      if (this.#pointerDown || this.#pinned !== null || source.count() === 0) return;
      this.#show(this.#shown ?? 0);
      this.#speak();
    });
    target.addEventListener("blur", () => {
      this.#pointerDown = false;
      if (this.#pinned === null) this.#show(null);
    });
    target.addEventListener("keydown", (event) => this.#key(event));
  }

  get pinned(): number | null {
    return this.#pinned;
  }

  /** Keep a point open. Choosing the open one again, or nothing, releases it. */
  choose(index: number | null): void {
    if (this.#source.holds === false) {
      this.#source.onChoose?.(index);
      return;
    }
    const next = index === this.#pinned ? null : index;
    this.#pinned = next;
    this.#show(next ?? (document.activeElement === this.#source.target ? this.#shown : null), true);
    if (next !== null) this.#speak();
    this.#source.onChoose?.(next);
  }

  /** Close the information without telling the figure. */
  release(): void {
    this.#pinned = null;
    this.#show(null);
  }

  /** Put the information back in its place after the figure is drawn again. */
  refresh(): void {
    if (this.#shown === null) return;
    if (this.#shown >= this.#source.count()) this.release();
    else this.#show(this.#shown, true);
  }

  #under(event: MouseEvent): number | null {
    const box = this.#source.plot.getBoundingClientRect();
    return this.#source.nearest(event.clientX - box.left, event.clientY - box.top);
  }

  #key(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey || this.#source.count() === 0) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (this.#shown !== null) this.choose(this.#shown);
      return;
    }
    if (event.key === "Escape") {
      if (this.#pinned === null) return;
      event.stopPropagation();
      this.choose(null);
      return;
    }
    if (!STEP_KEYS.has(event.key)) return;
    event.preventDefault();
    if (this.#pinned !== null) {
      this.#pinned = null;
      this.#source.onChoose?.(null);
    }
    this.#show(this.#shown === null ? 0 : this.#source.step(this.#shown, event.key) ?? this.#shown);
    this.#speak();
  }

  #speak(): void {
    if (this.#shown !== null) this.#source.announce(pointText(this.#source.point(this.#shown)));
  }

  #show(index: number | null, again = false): void {
    if (index === this.#shown && !again) return;
    this.#shown = index;
    this.#tip.hidden = index === null;
    this.#ring.hidden = true;
    const open = index !== null && this.#pinned === index;
    this.#tip.classList.toggle("is-open", open);
    if (index === null) return;
    const point = this.#source.point(index);
    this.#ring.hidden = point.row === true;
    this.#ring.style.setProperty("--x", `${point.x}px`);
    this.#ring.style.setProperty("--y", `${point.y}px`);
    this.#tip.replaceChildren(
      ...this.#word(point, open),
      ...point.lines.map((line) => html("span", {}, line)),
    );
    this.#place(point);
  }

  #word(point: PlotPoint, open: boolean): HTMLElement[] {
    const { word } = point;
    if (word === undefined) return [];
    return [open
      ? button("corpus-tip-word", word, () => this.#source.openWord(word), { "aria-label": `Search for ${word}` })
      : html("b", { class: "corpus-tip-word" }, word)];
  }

  #place(point: PlotPoint): void {
    const { plot } = this.#source;
    const left = Math.max(0, Math.min(point.x + 14, plot.clientWidth - this.#tip.offsetWidth));
    const below = point.y + 16;
    const top = below + this.#tip.offsetHeight > plot.clientHeight
      ? Math.max(0, point.y - this.#tip.offsetHeight - 12)
      : below;
    this.#tip.style.setProperty("--x", `${left}px`);
    this.#tip.style.setProperty("--y", `${top}px`);
  }
}
