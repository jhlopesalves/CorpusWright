/**
 * Rows of one height in an element that scrolls, of which only those in view are in the document.
 *
 * Browsers limit the height of an element, so the area that scrolls has at most `TALLEST` pixels.
 * Beyond that, its position stands for a share of the whole list, and small movements are followed
 * pixel by pixel so that the wheel and the arrows still move by rows.
 */
const TALLEST = 8_000_000;
const SPARE_ROWS = 12;
/** How long after the last movement the area is brought back to the place that stands for the rows. */
const REST_MS = 140;

export interface VirtualRowsOptions {
  /** Make the row at a place. It is called once for as long as the row stays in the document. */
  draw(index: number): HTMLElement;
  /** Called after the rows in view have changed, with the first and the one after the last. */
  moved?(first: number, end: number): void;
}

export class VirtualRows {
  readonly #scroller: HTMLElement;
  readonly #options: VirtualRowsOptions;
  readonly #track: HTMLElement;
  readonly #rows = new Map<number, HTMLElement>();
  #count = 0;
  #height = 1;
  /** Where the top of the view lies in the whole list, in pixels. */
  #top = 0;
  /** The position that was last read or written, to tell a small movement from a jump. */
  #position = 0;
  #rest = 0;

  constructor(scroller: HTMLElement, options: VirtualRowsOptions) {
    this.#scroller = scroller;
    this.#options = options;
    this.#track = document.createElement("div");
    this.#track.className = "rows-track";
    scroller.append(this.#track);
    scroller.addEventListener("scroll", () => this.#follow(), { passive: true });
  }

  get track(): HTMLElement {
    return this.#track;
  }

  get first(): number {
    return Math.floor(this.#top / this.#height);
  }

  get #whole(): number {
    return this.#count * this.#height;
  }

  get #tall(): number {
    return Math.min(this.#whole, TALLEST);
  }

  /** The furthest that the whole list, and the area that stands for it, can be scrolled. */
  get #ends(): { list: number; area: number } {
    const view = this.#scroller.clientHeight;
    return { list: Math.max(0, this.#whole - view), area: Math.max(0, this.#tall - view) };
  }

  /** Show another list. The place is kept when it exists there and `top` is left out. */
  show(count: number, height: number, top = this.#top): void {
    this.#count = count;
    this.#height = height;
    this.#track.style.setProperty("--rows-height", `${this.#tall}px`);
    this.clear();
    this.#goTo(top);
  }

  /** Draw every row in view again. */
  clear(): void {
    for (const row of this.#rows.values()) row.remove();
    this.#rows.clear();
  }

  redraw(): void {
    this.clear();
    this.#draw();
  }

  /** The place of the view, to come back to it. */
  get top(): number {
    return this.#top;
  }

  goTo(top: number): void {
    this.#goTo(top);
  }

  /** Bring a row into view, near the edge that it was beyond. */
  reveal(index: number, spare = 1): void {
    const view = this.#scroller.clientHeight;
    const start = index * this.#height;
    const room = spare * this.#height;
    if (start - room < this.#top) this.#goTo(start - room);
    else if (start + this.#height + room > this.#top + view) this.#goTo(start + this.#height + room - view);
  }

  /** Put a row in the middle of the view. */
  centre(index: number): void {
    this.#goTo((index + 0.5) * this.#height - this.#scroller.clientHeight / 2);
  }

  row(index: number): HTMLElement | null {
    return this.#rows.get(index) ?? null;
  }

  /** The height of the view changed. */
  resize(): void {
    this.#goTo(this.#top);
  }

  #goTo(top: number): void {
    const { list, area } = this.#ends;
    this.#top = Math.min(list, Math.max(0, top));
    this.#position = list === 0 ? 0 : this.#whole === this.#tall ? this.#top : this.#top / list * area;
    if (Math.abs(this.#scroller.scrollTop - this.#position) >= 1) this.#scroller.scrollTop = this.#position;
    this.#position = this.#scroller.scrollTop;
    this.#draw();
  }

  #follow(): void {
    const position = this.#scroller.scrollTop;
    const moved = position - this.#position;
    if (moved === 0) return;
    this.#position = position;
    const { list, area } = this.#ends;
    if (this.#whole === this.#tall) this.#top = position;
    else if (position <= 0) this.#top = 0;
    else if (position >= area - 1) this.#top = list;
    else if (Math.abs(moved) <= 2 * this.#scroller.clientHeight) {
      // The wheel, a key or a finger moves by rows. The area is moved to agree with it afterwards.
      this.#top = Math.min(list, Math.max(0, this.#top + moved));
      window.clearTimeout(this.#rest);
      this.#rest = window.setTimeout(() => this.#goTo(this.#top), REST_MS);
    } else this.#top = position / area * list;
    this.#draw();
  }

  #draw(): void {
    const view = this.#scroller.clientHeight;
    const first = Math.max(0, Math.floor(this.#top / this.#height) - SPARE_ROWS);
    const end = Math.min(this.#count, Math.ceil((this.#top + view) / this.#height) + SPARE_ROWS);
    const held = document.activeElement;
    for (const [index, row] of this.#rows) {
      if ((index >= first && index < end) || row.contains(held)) continue;
      row.remove();
      this.#rows.delete(index);
    }
    // The rows are placed from the position of the view, which need not be their place in the whole list.
    const shift = this.#position - this.#top;
    let after: HTMLElement | null = null;
    for (let index = end - 1; index >= first; index -= 1) {
      let row = this.#rows.get(index);
      if (!row) {
        row = this.#options.draw(index);
        this.#rows.set(index, row);
        this.#track.insertBefore(row, after);
      }
      after = row;
    }
    for (const [index, row] of this.#rows) {
      row.style.setProperty("--row-y", `${index * this.#height + shift}px`);
    }
    this.#options.moved?.(first, end);
  }
}
