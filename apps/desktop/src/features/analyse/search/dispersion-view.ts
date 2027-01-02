/** How the occurrences are spread over the texts: the figure, and the same numbers as a table. */
import type { TextSize } from "../corpus/answers";
import { decimal, fileName, rate, whole } from "../corpus/format";
import { button, html, svg } from "../corpus/markup";
import { PointExplorer, stepAlong } from "../corpus/points";
import { figureFile, saveFigure } from "../corpus/save-figure";
import { picker, segments, type Field } from "../fields";
import type { ConcordanceProfile } from "../ipc";
import type { SearchQuestion } from "./asks";
import { dispersionExport, orderedTexts } from "../../result-export/dispersion";
import type { Scope, Subcorpus } from "../scope/choice";
import { RATES, rateName, type RateChoice } from "../words/names";
import { dotAt, drawDispersion, type DispersionDrawing, type TextGroup, type TextRate } from "./dispersion-figure";
import { isInside } from "./strip";

type View = "figure" | "table";
type Column = "title" | "subcorpus" | "occurrences" | "tokens" | "rate" | "share";

const PER_STEP = 100;

/** The settings of the dispersion last while the project is open. */
export interface DispersionState {
  view: View;
  per: RateChoice;
  order: { by: Column; ascending: boolean };
}

export const initialDispersion = (): DispersionState => ({
  view: "figure", per: "none", order: { by: "occurrences", ascending: false },
});

export interface DispersionHost {
  /** Show a text at its first occurrence. */
  openText(documentId: number, from: HTMLElement | SVGElement): void;
  announce(text: string): void;
  textScale(): number;
}


/** The rates of the texts by subcorpus, from the occurrences of each text and its tokens. */
export function textGroups(
  { documentIds, documentCounts, totalHits }: ConcordanceProfile,
  sizes: readonly TextSize[],
  subcorpora: readonly Subcorpus[],
  scope: Scope,
): TextGroup[] {
  const parts = subcorpora.length > 0 ? subcorpora : [{ name: "", ids: sizes.map(({ id }) => id), tokens: 0 }];
  const partOf = new Map(parts.flatMap(({ ids }, index) => ids.map((id) => [id, index] as const)));
  const groups = parts.map((part) => ({
    name: part.name,
    rates: [] as TextRate[],
    texts: scope.ids === null ? part.ids.length : part.ids.filter((id) => scope.ids!.has(id)).length,
  }));
  documentIds.forEach((id, index) => {
    const { path, tokens } = sizes[id];
    const occurrences = documentCounts[index];
    const group = groups[partOf.get(id)!];
    group.rates.push({
      id, title: fileName(path), subcorpus: group.name, occurrences, tokens,
      rate: occurrences / tokens, share: occurrences / totalHits,
    });
  });
  return groups.filter((_, index) => subcorpora.length === 0 || isInside(scope, parts[index]));
}

export class DispersionView {
  readonly element: HTMLElement;
  readonly tools: HTMLElement[];
  readonly #state: DispersionState;
  readonly #host: DispersionHost;
  readonly #lead = html("p", { class: "corpus-lead" });
  readonly #svg = svg("svg", {
    class: "corpus-plot", role: "group", tabindex: 0,
    "aria-label": "Occurrences of the query in each text, by subcorpus",
  });
  readonly #plot = html("div", { class: "corpus-plot-area corpus-text" }, this.#svg);
  readonly #points: PointExplorer;
  readonly #figure: HTMLElement;
  readonly #head = html("tr");
  readonly #body = html("tbody");
  readonly #more: HTMLButtonElement;
  readonly #note = html("p", { class: "dispersion-note" });
  readonly #table: HTMLElement;
  readonly #view: Field<View | null>;
  #query = "";
  #groups: TextGroup[] | null = null;
  #drawing: DispersionDrawing | null = null;
  #shown = PER_STEP;

  constructor(state: DispersionState, host: DispersionHost) {
    this.#state = state;
    this.#host = host;
    const save = button("corpus-link", "Save SVG", () => this.#save(), { "aria-label": "Save SVG: dispersion" });
    this.#figure = html("div", { class: "dispersion-figure" },
      html("div", { class: "dispersion-lead" }, this.#lead, save), this.#plot);
    this.#points = new PointExplorer({
      target: this.#svg,
      plot: this.#plot,
      holds: false,
      count: () => this.#drawing?.points.length ?? 0,
      point: (index) => this.#drawing!.points[index],
      nearest: (x, y) => this.#drawing && dotAt(this.#drawing, x, y),
      step: (from, key) => stepAlong(from, key, this.#drawing!.points.length),
      openWord: () => { /* The text is opened, not searched. */ },
      announce: (text) => host.announce(text),
      onChoose: (index) => { if (index !== null) host.openText(this.#drawing!.ids[index], this.#svg); },
    });
    this.#more = button("corpus-link dispersion-more", "Show 100 more", () => {
      this.#shown += PER_STEP;
      this.#drawRows();
    }, { hidden: true });
    this.#table = html("div", { class: "dispersion-table" },
      html("table", { class: "words-table", "aria-label": "Texts with the query" }, html("thead", {}, this.#head), this.#body),
      this.#more, this.#note);
    this.element = html("div", { class: "search-dispersion" }, this.#figure, this.#table);
    this.#view = segments<View>("View", [["figure", "Figure"], ["table", "Table"]], state.view, (view) => {
      state.view = view;
      this.#draw();
    });
    this.tools = [
      picker("Rate", RATES, state.per, (per) => {
        state.per = per;
        if (per === "none" && state.order.by === "rate") state.order = { by: "occurrences", ascending: false };
        this.#draw();
      }).element,
      this.#view.element,
    ];
    this.#head.addEventListener("click", (event) => {
      const by = (event.target as Element).closest<HTMLElement>("[data-order]")?.dataset.order as Column | undefined;
      if (by) this.#orderBy(by);
    });
    this.#body.addEventListener("click", (event) => {
      const row = (event.target as Element).closest<HTMLElement>("[data-text]");
      if (row) host.openText(Number(row.dataset.text), row.querySelector("button")!);
    });
    new ResizeObserver(() => this.#drawFigure()).observe(this.#plot);
  }

  exportSource(question:SearchQuestion,sizes:readonly TextSize[],subcorpora:readonly Subcorpus[],texts:number,tokens:number,version:number,dp:{dp:number;randomDp:number|null}) {
    if(!this.#groups||!this.#groups.some(g=>g.rates.length))return null;
    return dispersionExport(question,{...this.#state,order:{...this.#state.order}},this.#groups,sizes,subcorpora,texts,tokens,version,dp);
  }

  /** The texts of another search, or null while their sizes are not known. */
  show(query: string, groups: TextGroup[] | null): void {
    this.#query = query;
    this.#groups = groups;
    this.#drawing = null;
    this.#shown = PER_STEP;
    this.#points.release();
    this.element.setAttribute("aria-busy", String(groups === null));
    this.#draw();
  }

  resume(): void {
    this.#drawFigure();
  }

  #draw(): void {
    const { view } = this.#state;
    this.#view.set(view);
    this.#figure.hidden = view !== "figure";
    this.#table.hidden = view !== "table";
    if (view === "figure") this.#drawFigure();
    else this.#drawTable();
  }

  get #caption(): string {
    const parts = this.#groups && this.#groups[0]?.name !== "" ? "the subcorpus" : "the corpus";
    const { per } = this.#state;
    return `${per === "none" ? "Occurrences" : `Occurrences ${rateName(per)} tokens`}, one dot per text that contains the query. ${per === "none" ? "Texts with the same number are spread around it. " : ""}The vertical mark is the median of all texts in ${parts}, including those without the query.`;
  }

  #drawFigure(): void {
    const width = this.#plot.clientWidth;
    if (!this.#groups) {
      this.#svg.replaceChildren();
      return;
    }
    if (this.#state.view !== "figure" || width === 0) return;
    this.#lead.textContent = this.#caption;
    const drawing = drawDispersion(this.#groups, this.#state.per, { width, scale: this.#host.textScale() });
    this.#drawing = drawing;
    this.#svg.setAttribute("viewBox", `0 0 ${width} ${drawing.height}`);
    this.#svg.setAttribute("height", String(drawing.height));
    this.#svg.replaceChildren(...drawing.marks);
    this.#points.refresh();
  }

  #save(): void {
    const drawing = this.#drawing;
    if (!drawing) return;
    const title = `Dispersion of “${this.#query}”`;
    void saveFigure(title, () => figureFile(this.#plot, drawing, { title, caption: this.#caption }, this.#host.textScale()));
  }

  get #columns(): Array<[by: Column, name: string, role: string]> {
    const { per } = this.#state;
    const columns: Array<[Column, string, string]> = [
      ["title", "Text", ""],
      ["subcorpus", "Subcorpus", "is-wide"],
      ["occurrences", "Occurrences", ""],
      ["tokens", "Tokens", "is-number is-wide"],
      ...(per === "none" ? [] : [["rate", rateName(per).replace("per", "Per"), "is-number"] as [Column, string, string]]),
      ["share", "Share of occurrences", "is-number is-wide"],
    ];
    return columns.filter(([by]) => by !== "subcorpus" || this.#groups!.some(({ name }) => name !== ""));
  }

  #orderBy(by: Column): void {
    const { order } = this.#state;
    const ascending = order.by === by ? !order.ascending : by === "title" || by === "subcorpus";
    this.#state.order = { by, ascending };
    this.#shown = PER_STEP;
    this.#drawTable();
  }

  #drawTable(): void {
    if (!this.#groups) return;
    const { order } = this.#state;
    const held = (document.activeElement as HTMLElement | null)?.dataset.order;
    this.#head.replaceChildren(...this.#columns.map(([by, name, role]) => html("th", {
      scope: "col", class: role, "aria-sort": order.by === by ? order.ascending ? "ascending" : "descending" : "none",
    }, html("button", { type: "button", "data-order": by }, name))));
    if (held) this.#head.querySelector<HTMLElement>(`[data-order="${held}"]`)?.focus({ preventScroll: true });
    this.#drawRows();
  }

  #drawRows(): void {
    const { order: { by, ascending }, per } = this.#state;
    const rows = orderedTexts(this.#groups!.flatMap(({rates})=>rates),this.#state.order);
    const most = rows.reduce((highest, row) => Math.max(highest, row.occurrences), 0);
    const columns = this.#columns;
    const drawn = this.#body.dataset.order === `${by} ${ascending} ${per} ${this.#query}` ? this.#body.childElementCount : 0;
    this.#body.dataset.order = `${by} ${ascending} ${per} ${this.#query}`;
    if (drawn === 0) this.#body.replaceChildren();
    this.#body.append(...rows.slice(drawn, this.#shown).map((row) => {
      const bar = html("i");
      bar.style.setProperty("--count", String(row.occurrences));
      bar.style.setProperty("--most", String(most));
      const cells: Record<Column, HTMLElement | string> = {
        title: html("button", { type: "button", class: "dispersion-title corpus-text" }, row.title),
        subcorpus: row.subcorpus,
        occurrences: html("span", { class: "words-bar" }, html("span", {}, whole(row.occurrences)), bar),
        tokens: whole(row.tokens),
        rate: per === "none" ? "" : rate(row.rate, Number(per)),
        share: `${decimal(row.share * 100, 1)}%`,
      };
      return html("tr", { "data-text": row.id }, ...columns.map(([column, , role]) => html("td", { class: role }, cells[column])));
    }));
    this.#more.hidden = rows.length <= this.#shown;
    const without = this.#groups!.reduce((sum, group) => sum + group.texts - group.rates.length, 0);
    this.#note.textContent = `${whole(without)} ${without === 1 ? "text does" : "texts do"} not contain the query.`;
  }
}
