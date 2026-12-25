/**
 * The lines of one search in one order, read in pages as they come into view.
 *
 * Only the pages in view and the two beside them are asked for. When the view moves on, the pages that
 * it left are not asked for any more, so a long scroll does not leave a queue behind it.
 */
import type { ConcordanceRow } from "../ipc";

const AT_ONCE = 2;
const KEPT_PAGES = 80;

export interface LinePage<Row> {
  totalHits: number;
  offset: number;
  rows?: readonly Row[] | null;
}

export interface LinePagesOptions<Row = ConcordanceRow> {
  size: number;
  ask(offset: number): Promise<LinePage<Row>>;
  /** Lines arrived, from the first to the one after the last. */
  arrived(first: number, end: number): void;
  failed(message: string): void;
}

export class LinePages<Row = ConcordanceRow> {
  readonly #options: LinePagesOptions<Row>;
  readonly #pages = new Map<number, readonly Row[]>();
  readonly #asked = new Map<number, Promise<readonly Row[]>>();
  readonly #refused = new Set<number>();
  #wanted: number[] = [];
  #total: number | null = null;
  #open = true;

  constructor(options: LinePagesOptions<Row>) {
    this.#options = options;
  }

  /** All the lines, known from the first answer. */
  get total(): number | null {
    return this.#total;
  }

  /** Receive a page that another question already brought. */
  receive(result: LinePage<Row>): void {
    this.#total = result.totalHits;
    this.#keep(result.offset / this.#options.size, result.rows ?? []);
  }

  peek(index: number): Row | null {
    const { size } = this.#options;
    return this.#pages.get(Math.floor(index / size))?.[index % size] ?? null;
  }

  async get(index: number): Promise<Row> {
    const page = Math.floor(index / this.#options.size);
    const rows = this.#pages.get(page) ?? await this.#ask(page);
    const row = rows[index % this.#options.size];
    if (!row) throw new RangeError(`Line ${index + 1} does not exist.`);
    return row;
  }

  /** Say which lines are in view. */
  want(first: number, end: number): void {
    const { size } = this.#options;
    const last = this.#total === null ? 0 : Math.max(0, Math.ceil(this.#total / size) - 1);
    const from = Math.min(last, Math.floor(first / size));
    const to = Math.min(last, Math.floor(Math.max(first, end - 1) / size));
    const inView = Array.from({ length: to - from + 1 }, (_, step) => from + step);
    this.#wanted = [...inView, to + 1, from - 1].filter((page) => page >= 0 && page <= last);
    for (const page of this.#refused) if (!this.#wanted.includes(page)) this.#refused.delete(page);
    this.#next();
  }

  /** Nothing that arrives from now on is reported. */
  close(): void {
    this.#open = false;
    this.#wanted = [];
  }

  #next(): void {
    while (this.#open && this.#asked.size < AT_ONCE) {
      const page = this.#wanted.find((each) => !this.#pages.has(each) && !this.#asked.has(each) && !this.#refused.has(each));
      if (page === undefined) return;
      this.#ask(page).catch(() => { /* Reported below. */ });
    }
  }

  #ask(page: number): Promise<readonly Row[]> {
    const known = this.#asked.get(page);
    if (known) return known;
    const { size, ask, failed } = this.#options;
    const asked = ask(page * size).then((result) => {
      this.#asked.delete(page);
      this.#total = result.totalHits;
      const rows = result.rows ?? [];
      if (this.#open) this.#keep(page, rows);
      this.#next();
      return rows;
    }, (error: unknown) => {
      this.#asked.delete(page);
      this.#refused.add(page);
      if (this.#open) failed(`${error}`);
      this.#next();
      throw error;
    });
    this.#asked.set(page, asked);
    return asked;
  }

  #keep(page: number, rows: readonly Row[]): void {
    this.#pages.set(page, rows);
    for (const old of this.#pages.keys()) {
      if (this.#pages.size <= KEPT_PAGES) break;
      if (old !== page && !this.#wanted.includes(old)) this.#pages.delete(old);
    }
    const first = page * this.#options.size;
    this.#options.arrived(first, first + rows.length);
  }
}
