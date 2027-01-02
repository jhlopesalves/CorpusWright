/**
 * The collocates of a query: the chart, and beside it the list or one collocate.
 *
 * The core counts the words around the query once. Another window, side, minimum, measure or order is
 * answered from that count.
 */
import { GenerationCounter } from "../../../app/generation";
import type { ConcordanceCollocateRow, ConcordanceCollocationResult, ConcordanceCollocationSortKey } from "../ipc";
import { counted, decimal, whole } from "../corpus/format";
import { button, html, svg } from "../corpus/markup";
import { PointExplorer } from "../corpus/points";
import { figureFile, measureWith, saveFigure, withFileColours } from "../corpus/save-figure";
import { stepAlong } from "../corpus/points";
import { numberField, picker, segments, tick } from "../fields";
import { chosenMark, WORD_RADIUS } from "../marks";
import {
  type CollocateOrder,
  type CollocateSettings,
  type LineFilter,
  type LineKey,
  type Measure,
  type SearchAnswers,
} from "./asks";
import { collocateAt, drawCollocates, extentOf, isPlaced, type CollocatesDrawing, type Extent } from "./collocates-chart";
import { contextParts, nodeParts } from "./line-text";
import { measureName, MEASURES, score, windowName, undefinedLogRatioNote } from "./measures";

import { collocatesExport, listedCollocates } from "../../result-export/collocates";

type Positions = "shares" | "counts";

const PER_STEP = 60;
const CARD_LINES = 30;
/** The words of a line that the card has room for. */
const CARD_WORDS = 7;
/** The core counts the first five positions on each side. */
const COUNTED_POSITIONS = 5;

/** The settings of the collocates last while the project is open. */
export interface CollocatesState {
  settings: CollocateSettings;
  order: CollocateOrder;
  positions: Positions;
}

export const initialCollocates = (): CollocatesState => ({
  settings: { span: 5, side: "both", minimumNear: 5, minimumFrequency: 5, hideStopwords: false },
  order: { measure: "g2", by: "association", direction: "desc" },
  positions: "shares",
});

export interface CollocatesHost {
  /** Show the lines with a word, from the one at a place when it is given. */
  showLines(filter: LineFilter, line?: number): void;
  /** The keys that order the lines at present. */
  lineKeys(): readonly LineKey[];
  announce(text: string): void;
  textScale(): number;
}

interface Received {
  answer: ConcordanceCollocationResult;
  extent: Extent | null;
}

export class CollocatesView {
  readonly element: HTMLElement;
  readonly tools: HTMLElement[];
  readonly #state: CollocatesState;
  readonly #host: CollocatesHost;
  readonly #requests = new GenerationCounter<"search-collocates">();
  readonly #cards = new GenerationCounter<"search-collocate-lines">();
  readonly #ring = svg("g", { "aria-hidden": "true" });
  readonly #svg = svg("svg", {
    class: "corpus-plot", role: "group", tabindex: 0,
    "aria-label": "Collocates by co-occurrence frequency and log ratio",
  });
  readonly #plot: HTMLElement;
  readonly #save: HTMLButtonElement;
  readonly #points: PointExplorer;
  readonly #side = html("div", { class: "collocates-side" });
  readonly #status = html("p", { class: "corpus-lead", role: "status" });
  readonly #listPart: HTMLElement;
  readonly #body = html("div", { class: "collocates-rows" });
  readonly #more: HTMLButtonElement;
  readonly #note = html("p", { class: "collocates-note" });
  readonly #heads: Record<ConcordanceCollocationSortKey, HTMLButtonElement>;
  readonly #measure;
  readonly #positions;
  readonly #sides;
  #answers: SearchAnswers | null = null;
  /** The question that was last asked. */
  #asked = "";
  #received: Received | null = null;
  /** The extremes for the present window, side and minimums. */
  #extent: { key: string; value: Extent | null } | null = null;
  #drawing: CollocatesDrawing | null = null;
  #shown = PER_STEP;
  #word: string | null = null;
  #listTop = 0;

  constructor(state: CollocatesState, host: CollocatesHost) {
    this.#state = state;
    this.#host = host;
    this.#save = button("corpus-link collocates-save", "Save SVG", () => this.#saveChart(), { "aria-label": "Save SVG: collocates", hidden: true });
    this.#plot = html("div", { class: "collocates-plot corpus-plot-area corpus-text" }, this.#svg);
    this.#points = new PointExplorer({
      target: this.#svg,
      plot: this.#plot,
      holds: false,
      count: () => this.#drawing?.points.length ?? 0,
      point: (index) => this.#drawing!.points[index],
      nearest: (x, y) => this.#drawing && collocateAt(this.#drawing, x, y),
      step: (from, key) => stepAlong(from, key, this.#drawing!.points.length),
      openWord: () => { /* The word is chosen, not searched. */ },
      announce: (text) => host.announce(text),
      onChoose: (index) => this.#choose(index === null ? null : this.#drawing!.points[index].word!),
    });

    const head = (by: ConcordanceCollocationSortKey, name: string): HTMLButtonElement =>
      button("collocates-order", name, () => this.#orderBy(by), { "data-by": by });
    this.#heads = {
      nearQuery: head("nearQuery", "Near"), corpusFrequency: head("corpusFrequency", "Corpus"), association: head("association", ""),
    };
    this.#measure = picker("Measure", MEASURES, state.order.measure, (measure: Measure) => {
      state.order = { measure, by: "association", direction: "desc" };
      this.#shown = PER_STEP;
      void this.#ask();
    });
    this.#positions = segments<Positions>("Position", [["shares", "Shares"], ["counts", "Counts"]], state.positions, (positions) => {
      state.positions = positions;
      this.#positions.set(positions);
      this.#drawRows();
    });
    this.#more = button("corpus-link collocates-more", "", () => {
      this.#shown += PER_STEP;
      this.#drawRows();
    }, { hidden: true });
    this.#listPart = html("div", { class: "collocates-list" },
      html("div", { class: "collocates-top" }, this.#measure.element,
        html("span", { class: "collocates-positions" }, "Position ", this.#positions.element)),
      html("div", { class: "collocate is-head" }, html("span", {}, "Collocate"), html("span"), this.#heads.nearQuery,
        this.#heads.corpusFrequency, this.#heads.association),
      this.#body, this.#more, this.#note);
    this.element = html("div", { class: "search-collocates" }, html("div", { class: "collocates-chart" }, this.#plot, this.#save), this.#side);

    const { settings } = state;
    const change = (next: Partial<CollocateSettings>): void => {
      Object.assign(settings, next);
      this.#word = null;
      this.#shown = PER_STEP;
      void this.#ask();
    };
    this.#sides = segments<CollocateSettings["side"]>("Side", [["left", "Left"], ["both", "Both sides"], ["right", "Right"]],
      settings.side, (side) => {
        this.#sides.set(side);
        change({ side });
      });
    this.tools = [
      numberField("Window", settings.span, { minimum: 1, maximum: 20, unit: (span) => span === 1 ? "token" : "tokens" }, (span) => change({ span })).element,
      this.#sides.element,
      numberField("Minimum co-occurrences", settings.minimumNear, { minimum: 1 }, (minimumNear) => change({ minimumNear })).element,
      numberField("Minimum frequency", settings.minimumFrequency, { minimum: 1 }, (minimumFrequency) => change({ minimumFrequency })).element,
      tick("Hide stopwords", settings.hideStopwords, (hideStopwords) => change({ hideStopwords })).element,
    ];
    this.#side.addEventListener("click", (event) => {
      const word = (event.target as Element).closest<HTMLElement>("[data-word]")?.dataset.word;
      if (word !== undefined) this.#choose(word);
    });
    new ResizeObserver(() => this.#drawChart()).observe(this.#plot);
  }

  exportSource(texts:number,tokens:number,version:number,dp:{dp:number;randomDp:number|null}) {
    if(!this.#answers||!this.#received||this.element.getAttribute("aria-busy")==="true"||!this.#listed.length)return null;
    return collocatesExport(this.#answers.question,{...this.#state.settings},{...this.#state.order},this.#received.answer,texts,tokens,version,dp);
  }

  /** Another search. Its collocates are asked for when the tab is open. */
  show(answers: SearchAnswers): void {
    this.#answers = answers;
    this.#requests.next();
    this.#asked = "";
    this.#extent = null;
    this.#word = null;
    this.#shown = PER_STEP;
    this.#listTop = 0;
    this.#clear();
  }

  resume(): void {
    if (this.#asked === "") void this.#ask();
    else this.#drawChart();
  }

  /** Close the collocate that is open. Return false when none is. */
  release(): boolean {
    if (this.#word === null) return false;
    this.#choose(null);
    return true;
  }

  #clear(): void {
    this.#received = null;
    this.#drawing = null;
    this.#points.release();
    this.#svg.replaceChildren();
    this.#save.hidden = true;
    this.#cards.next();
  }

  get #settingsKey(): string {
    return JSON.stringify(this.#state.settings);
  }

  async #ask(): Promise<void> {
    const answers = this.#answers;
    if (!answers) return;
    const settings = { ...this.#state.settings };
    const { order } = this.#state;
    const key = this.#settingsKey;
    const request = this.#requests.next();
    this.#asked = JSON.stringify([key, order]);
    this.#drawHeads();
    if (this.#extent?.key !== key || !this.#received) {
      this.#clear();
      this.#say("Computing the collocates");
    } else this.element.setAttribute("aria-busy", "true");
    try {
      const answer = await answers.collocates(settings, order);
      const extent = this.#extent?.key === key ? this.#extent.value : await extentOfAll(answers, settings, answer);
      if (!this.#requests.isCurrent(request)) return;
      this.#extent = { key, value: extent };
      this.#received = { answer, extent };
      this.#draw();
    } catch (error) {
      if (!this.#requests.isCurrent(request)) return;
      // The next time that the tab is opened, the question is asked again.
      this.#asked = "";
      this.#clear();
      this.#say(`${error}`);
    } finally {
      if (this.#requests.isCurrent(request)) this.element.removeAttribute("aria-busy");
    }
  }

  #say(message: string): void {
    this.#status.textContent = message;
    this.#side.replaceChildren(this.#status);
  }

  #orderBy(by: ConcordanceCollocationSortKey): void {
    const { order } = this.#state;
    this.#state.order = {
      ...order, by, direction: order.by === by && order.direction === "desc" ? "asc" : "desc",
    };
    this.#shown = PER_STEP;
    void this.#ask();
  }

  #choose(word: string | null): void {
    if (word === null && this.#word === null) return;
    const held = this.#side.contains(document.activeElement);
    const former = this.#word;
    if (former === null) this.#listTop = this.#side.scrollTop;
    this.#word = word;
    this.#drawSide();
    this.#markChosen();
    if (word !== null) this.#side.scrollTop = 0;
    else this.#side.scrollTop = this.#listTop;
    if (!held) return;
    const next = word !== null
      ? this.#side.querySelector<HTMLElement>("button")
      : this.#body.querySelector<HTMLElement>(`[data-word="${CSS.escape(former!)}"]`) ?? this.#heads.association;
    next?.focus({ preventScroll: true });
  }

  #draw(): void {
    this.#drawHeads();
    this.#drawChart();
    this.#drawSide();
  }

  #drawSide(): void {
    const { answer } = this.#received!;
    if (answer.rows.length === 0) {
      const { minimumNear, minimumFrequency } = this.#state.settings;
      this.#say(`No collocate has ${whole(minimumNear)} or more co-occurrences within ${
        windowName(this.#state.settings)} and a frequency of ${whole(minimumFrequency)} or more.`);
      return;
    }
    const chosen = this.#word === null ? undefined : (answer.associationRows.find(({ surface }) => surface === this.#word) ?? answer.rows.find(({ surface }) => surface === this.#word));
    if (chosen) {
      this.#side.replaceChildren(this.#card(chosen));
      return;
    }
    this.#word = null;
    this.#cards.next();
    this.#drawRows();
    if (this.#side.firstChild !== this.#listPart) this.#side.replaceChildren(this.#listPart);
  }

  #drawHeads(): void {
    const { order: { measure, by, direction }, settings } = this.#state;
    this.#measure.set(measure);
    this.#heads.association.textContent = measureName(measure);
    this.#heads.nearQuery.title = `Co-occurrences within ${windowName(settings)}`;
    this.#heads.corpusFrequency.title = "Frequency in the selected texts";
    for (const [key, head] of Object.entries(this.#heads)) {
      head.setAttribute("aria-pressed", String(key === by));
      head.classList.toggle("is-ascending", direction === "asc");
    }
  }

  /** The rows of the list. Ordered by association, only the words that the query attracts are in it. */
  get #listed(): ConcordanceCollocateRow[] {
    return listedCollocates(this.#received!.answer, this.#state.order);
  }

  #drawRows(): void {
    if (!this.#received) return;
    const { settings, order: { measure, by }, positions } = this.#state;
    const { totalCandidates, rows: received } = this.#received.answer;
    const listed = this.#listed;
    const eligible = by === "association" ? this.#received.answer.associationCandidates : totalCandidates;
    const rows = listed.slice(0, this.#shown);
    const held = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".collocates-rows [data-word]")?.dataset.word;
    const most = positions === "counts"
      ? Math.max(1, ...rows.flatMap(({ positionCounts: { left, right } }) => [...left, ...right])) : null;
    this.#body.replaceChildren(...rows.map((row) => button("collocate", [
      html("b", { class: "corpus-text" }, row.surface),
      html("i", { title: positionsText(row, settings) }, positionBars(row, settings, most)),
      html("span", {}, whole(row.o11)),
      html("span", {}, whole(row.collocateFrequency)),
      html("span", {}, score(row, measure)),
    ], () => { /* The list answers for its rows. */ }, { "data-word": row.surface })));
    if (held !== undefined) this.#body.querySelector<HTMLElement>(`[data-word="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    const left = listed.length - rows.length;
    this.#more.hidden = left <= 0;
    this.#more.textContent = `Show ${whole(Math.min(PER_STEP, left))} more`;

    const unplaced = received.filter((row) => !isPlaced(row)).length;
    this.#note.replaceChildren(...[
      eligible > listed.length
        ? `The first ${whole(listed.length)} of ${whole(eligible)} collocates are included.`
        : by === "association" ? "" : `${counted(totalCandidates, "collocate reaches", "collocates reach")} both minimums.`,
      by === "association" ? "Association lists include only words more frequent inside the window than outside." : "",
      by === "association" && measure === "logRatio" ? undefinedLogRatioNote : "",
      by === "association" && !listed.length ? "No collocate meets the attraction condition with a defined score." : "",
      by === "association" && totalCandidates > received.length
        ? `The chart uses ${whole(received.length)} of ${whole(totalCandidates)} candidates.` : "",
      unplaced > 0 ? `${counted(unplaced, "collocate occurs", "collocates occur")} only inside the window. ${
        unplaced === 1 ? "It has no log ratio and is" : "They have no log ratio and are"} not in the chart.` : "",
      "Pale dots have G² below 10.83, a descriptive reference. At fixed proportions, G² grows with corpus size.",
    ].filter((sentence) => sentence !== "").join(" "));
  }

  #drawChart(): void {
    const width = this.#plot.clientWidth;
    const height = this.#plot.clientHeight;
    if (!this.#received || width === 0 || height === 0) return;
    const drawing = this.#chart(width, height, getComputedStyle(this.#plot).fontFamily);
    this.#drawing = drawing;
    this.#save.hidden = drawing === null;
    this.#svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.#svg.replaceChildren(...drawing?.marks ?? [], this.#ring);
    this.#points.refresh();
    this.#markChosen();
  }

  #chart(width: number, height: number, font: string): CollocatesDrawing | null {
    const { answer, extent } = this.#received!;
    if (!extent) return null;
    return drawCollocates(answer.rows, extent, this.#state.order.measure, windowName(this.#state.settings),
      { width, height, scale: this.#host.textScale() }, measureWith(font));
  }

  #markChosen(): void {
    this.#svg.querySelectorAll(".is-chosen, .is-behind").forEach((mark) => mark.classList.remove("is-chosen", "is-behind"));
    this.#ring.replaceChildren();
    const word = this.#word;
    const point = this.#drawing?.points.find((each) => each.word === word);
    if (word === null || !this.#drawing || !point) return;
    this.#drawing.words.get(word)?.classList.add("is-chosen");
    const scale = this.#host.textScale();
    const wide = measureWith(getComputedStyle(this.#plot).fontFamily)(word, 25 * scale);
    const written = this.#drawing.names.get(this.#drawing.points.indexOf(point));
    const mark = chosenMark(point.x, point.y, word, WORD_RADIUS.strong * scale, this.#drawing.width, wide,
      written !== undefined && written[0] < point.x);
    this.#ring.append(...mark);
    // The names in the way of the chosen one give it their place.
    const start = Number(mark[1].getAttribute("x")) - (mark[1].getAttribute("text-anchor") === "end" ? wide : 0);
    for (const [index, [left, top, width, height]] of this.#drawing.names) {
      const other = this.#drawing.points[index];
      if (other === point || left > start + wide + 4 || left + width < Math.min(start, point.x - 10)
        || top > point.y + 12 * scale || top + height < point.y - 16 * scale) continue;
      this.#drawing.words.get(other.word!)?.classList.add("is-behind");
    }
  }

  #card(row: ConcordanceCollocateRow): HTMLElement {
    const { settings } = this.#state;
    const answers = this.#answers!;
    const { scope } = answers.question;
    const expected = (row.o11 + row.o12) * row.collocateFrequency / (row.o11 + row.o12 + row.o21 + row.o22);
    const facts: Array<[string, string]> = [
      ["Co-occurrences", whole(row.o11)],
      ["Expected", decimal(expected, 1)],
      [scope.name === null ? "Corpus frequency" : `Frequency in ${scope.name}`, whole(row.collocateFrequency)],
      ...MEASURES.map(([measure, name]): [string, string] => [name, score(row, measure, measure === "g2" ? 1 : 2)]),
    ];
    const reach = Math.min(settings.span, COUNTED_POSITIONS);
    const filter: LineFilter = { word: row.surface, side: settings.side, window: settings.span, as: "collocate" };
    const all = button("corpus-link", "Show the lines", () => this.#host.showLines(filter));
    const lines = html("ul", { class: "corpus-text" });
    void this.#cardLines(filter, all, lines);
    return html("div", { class: "collocate-card" },
      button("corpus-link", "All collocates", () => this.#choose(null)),
      html("h2", { class: "corpus-text" }, row.surface),
      html("dl", {}, ...facts.map(([name, value]) => html("div", {}, html("dt", {}, name), html("dd", {}, value)))),
      // With the numbers above, these two give the whole table that the measures are computed from.
      html("p", { class: "collocate-totals" }, `Of ${
        counted(row.o11 + row.o12 + row.o21 + row.o22, "token", "tokens")} outside the query, ${
        whole(row.o11 + row.o12)} are in the windows.`),
      html("i", { class: "collocate-positions", title: positionsText(row, settings) }, positionBars(row, settings, null, true)),
      html("p", { class: "collocate-ends" },
        html("span", {}, settings.side === "right" ? "" : `${reach} left`),
        html("span", {}, settings.side === "left" ? "" : `${reach} right`)),
      all, lines);
  }

  async #cardLines(filter: LineFilter, all: HTMLButtonElement, list: HTMLElement): Promise<void> {
    const request = this.#cards.next();
    const answers = this.#answers!;
    const keys = this.#host.lineKeys();
    try {
      const { rows, totalHits } = await answers.lines(keys, filter, 0, CARD_LINES);
      if (!this.#cards.isCurrent(request)) return;
      all.textContent = `Show ${counted(totalHits, "line", "lines")}`;
      const style = { keys: [], filter, caseSensitive: answers.question.caseSensitive, words: CARD_WORDS };
      const side = (name: "left" | "right", line: (typeof rows & object)[number]): Array<HTMLElement | string> =>
        contextParts(name, line, style);
      list.replaceChildren(...rows!.map((line, index) => html("li", {}, button("collocate-line",
        [...side("left", line), html("mark", {}, ...nodeParts(line)), ...side("right", line)],
        () => this.#host.showLines(filter, index)))));
    } catch (error) {
      if (this.#cards.isCurrent(request)) list.replaceChildren(html("li", { class: "corpus-error", role: "alert" }, `${error}`));
    }
  }

  #saveChart(): void {
    if (!this.#received) return;
    const { query } = this.#answers!.question;
    const { settings, order: { measure } } = this.#state;
    const { clientWidth: width, clientHeight: height } = this.#plot;
    const title = `Collocates of “${query}”`;
    void saveFigure(title, () => {
      const font = withFileColours(this.#plot, (mount) => getComputedStyle(mount).getPropertyValue("--cw-font-reading"));
      return figureFile(this.#plot, this.#chart(width, height, font)!, {
        title,
        caption: `${counted(this.#received!.answer.fNode, "occurrence", "occurrences")} of the query. Words within ${
          windowName(settings)}, with ${whole(settings.minimumNear)} or more co-occurrences and a frequency of ${
          whole(settings.minimumFrequency)} or more. The words named have the highest ${measure === "logRatio" ? "" : `${measureName(measure)} or `}log ratio. Pale dots have G² below 10.83. At fixed proportions, G² grows with corpus size; the reference is descriptive.`,
      }, this.#host.textScale());
    });
  }
}

/** The extremes of all the collocates. When some were left out, the core gives those at each end. */
async function extentOfAll(
  answers: SearchAnswers,
  settings: CollocateSettings,
  answer: ConcordanceCollocationResult,
): Promise<Extent | null> {
  if (answer.totalCandidates <= answer.rows.length) return extentOf(answer.rows);
  const ends = await Promise.all((["nearQuery", "association"] as const).flatMap((by) =>
    (["asc", "desc"] as const).map((direction) => answers.collocates(settings, { measure: "logRatio", by, direction }, 1))));
  return extentOf([...answer.rows, ...ends.flatMap(({ rows }) => rows)]);
}

function positionsOf(
  { positionCounts }: ConcordanceCollocateRow,
  { span, side }: CollocateSettings,
): { left: number[]; right: number[] } {
  const reach = Math.min(span, COUNTED_POSITIONS);
  return {
    left: side === "right" ? [] : positionCounts.left.slice(0, reach),
    right: side === "left" ? [] : positionCounts.right.slice(0, reach),
  };
}

function positionsText(row: ConcordanceCollocateRow, settings: CollocateSettings): string {
  const { left, right } = positionsOf(row, settings);
  return [
    ...left.map((count, index) => `${index + 1} left: ${whole(count)}`).reverse(),
    ...right.map((count, index) => `${index + 1} right: ${whole(count)}`),
  ].join("\n");
}

/** Where the word stands around the query. As shares each word fills the height, as counts all have one scale. */
function positionBars(row: ConcordanceCollocateRow, settings: CollocateSettings, most: number | null, wide = false): SVGSVGElement {
  const { left, right } = positionsOf(row, settings);
  const step = 42 / Math.max(left.length, right.length, 1);
  const highest = most ?? Math.max(1, ...left, ...right);
  const bars = (counts: number[], at: (index: number) => number): SVGElement[] => counts.map((count, index) => {
    const height = Math.max(1, count / highest * 20);
    return svg("rect", { x: at(index), y: 22 - height, width: step - 2, height });
  });
  return svg("svg", { viewBox: "0 0 92 22", "aria-hidden": "true", preserveAspectRatio: wide ? "none" : null },
    ...bars(left, (index) => 42 - (index + 1) * step),
    svg("rect", { class: "is-query", x: 44.5, y: 0, width: 3, height: 22, rx: 1.5 }),
    ...bars(right, (index) => 52 + index * step));
}
