import { partsExport } from "../../result-export/parts";
import { SITE } from "../../../shared/site";
/** Key parts of speech: the differences, every text, and the words of the chosen class. */
import katex from "katex";
import { button, html, svg } from "../corpus/markup";
import { PointExplorer, stepAlong } from "../corpus/points";
import { fileName, whole } from "../corpus/format";
import { figureFile, saveFigure } from "../corpus/save-figure";
import { picker, segments } from "../fields";
import { partOfSpeech } from "../words/names";
import { optionalRate, proportional, rate, rateLabel, RATE_CHOICES, textScale, type RateChoice } from "./figures";
import { differencePlot, intervalOf, sideOf, signed, textsOfPart, timesOf, type PartsPlot } from "./parts-figures";
import type { KeynessPartsRow } from "../../../generated/KeynessPartsRow";
import { queryKeynessPart, queryKeynessParts, type KeynessPartResult, type KeynessPartsQuery, type KeynessPartsResult } from "../ipc";
import type { Build } from "../words/lists";

export interface Comparison {
  query: KeynessPartsQuery;
  /** The two names, as a sentence says them. */
  names: readonly [string, string];
  customA?: boolean;
}
type View = "differences" | "table";
const METHOD = "A contraction may have more than one annotated part. Each part contributes one occurrence and one unit to the denominator in Key parts of speech. Expected occurrences use the rate in the second group. Differences sum to zero. The ratio divides the two rates; its 95% interval measures variation when each text is excluded in turn. Texts without annotated parts do not enter the variance. Adjusted p-values are available for exploration; marks are unavailable pending validation. Annotation errors are not included in the interval.";
const FORMULAS = [
  String.raw`k_A-r_B\,t_A,\qquad R=\frac{r_A}{r_B},\qquad r=\frac{k}{t}`,
  String.raw`s^2=\sum_{g\in\{A,B\}}\frac{n_g-1}{n_g}\sum_{d\in g}\left(\log r_{(-d)}-\overline{\log r_{(-d)}}\right)^2,\qquad R\,e^{\pm t\,s}`,
];

export class PartsPage {
  readonly element = html("div", { class: "keyness keyness-content parts-page" });
  readonly #build: Build;
  readonly #openWord: (word: string) => void;
  readonly #isKey: (word: string) => boolean | null;
  readonly #changed: () => void;
  readonly #views; readonly #rateField; readonly #methodButton: HTMLButtonElement; readonly #save: HTMLButtonElement;
  readonly #method = html("div", { class: "key-method", hidden: true });
  readonly #stage = html("div", { class: "key-stage" });
  readonly #caption = html("p", { class: "key-caption" });
  readonly #detail = html("section", { class: "key-detail part-detail" });
  readonly #announcer = html("p", { class: "corpus-announcer", role: "status" });
  #view: View = "differences"; #rate: RateChoice = "none";
  #parts = new Map<string, KeynessPartResult>(); #question = "";
  #comparison: Comparison | null = null; #result: KeynessPartsResult | null = null;
  #chosen: string | null = null; #plot: PartsPlot | null = null; #width = 0; #serial = 0; #failed = "";

  constructor(build: Build, openWord: (word: string) => void, isKey: (word: string) => boolean | null, changed: () => void) {
    this.#build = build; this.#openWord = openWord; this.#isKey = isKey; this.#changed = changed;
    this.#views = segments<View>("View", [["differences", "Differences"], ["table", "Table"]], this.#view, (view) => { this.#view = view; this.#render(); });
    this.#rateField = picker("Rate", RATE_CHOICES, this.#rate, (choice) => { this.#rate = choice; this.#render(); });
    this.#methodButton = button("key-link", "Method", () => {
      this.#method.hidden = !this.#method.hidden; this.#methodButton.setAttribute("aria-expanded", String(!this.#method.hidden));
    }, { "aria-expanded": "false" });
    this.#save = button("key-link", "Save SVG", () => {
      const plot = this.#plot; if (!plot) return;
      void saveFigure("Key parts of speech", () => {
        const [a, b] = this.#comparison!.names;
        return figureFile(this.element, { width: plot.width, height: plot.height, marks: plot.marks, points: [] }, { title: `${a} against ${b}`, caption: this.#caption.textContent ?? "" }, 1);
      });
    });
    this.#method.append(html("p", {}, METHOD), html("p", {},
      html("a", { class: "key-link", href: SITE + "concepts/overview.html#keyness-parts", target: "_blank", rel: "noopener" }, "Methods: Key parts of speech")), ...FORMULAS.map((formula) => {
      const box = html("div", { class: "key-formula" }); box.innerHTML = katex.renderToString(formula, { displayMode: true, throwOnError: false }); return box;
    }));
    this.element.append(html("div", { class: "key-tools" }, this.#views.element,
      html("div", { class: "key-options" }, this.#rateField.element, this.#methodButton, this.#save)), this.#method, this.#stage, this.#caption, this.#detail, this.#announcer);
    new ResizeObserver(() => { const width = this.element.clientWidth; if (width > 0 && width !== this.#width) { this.#width = width; this.#render(); } }).observe(this.element);
  }

  show(comparison: Comparison | null, chosen: string | null = null): void {
    if (chosen) this.#chosen = chosen;
    const question = JSON.stringify(comparison?.query ?? null);
    this.#comparison = comparison;
    if (question === this.#question && (this.#result || this.#failed === "")) { if (this.#result) { this.#mark(); this.#renderDetail(); } return; }
    this.#question = question; this.#result = null; this.#parts.clear(); this.#failed = "";
    const serial = ++this.#serial;
    this.#render();
    if (!comparison) return;
    void this.#build.ask(() => queryKeynessParts(comparison.query, this.#build.config)).then((result) => {
      if (serial !== this.#serial) return;
      this.#result = result;
      if (!result.rows.some((row) => row.upos === this.#chosen)) {
        this.#chosen = result.rows[0]?.upos ?? null;
        this.#announcer.textContent = this.#chosen ? partOfSpeech(this.#chosen) : "No parts of speech.";
      }
      this.#render(); this.#read();
    }).catch((error) => { if (serial === this.#serial) { this.#failed = String(error); this.#render(); } });
  }
  exportSource() { return this.#comparison && this.#result ? partsExport(this.#comparison,this.#result,this.#view,this.#rate,this.#build.corpusVersion) : null; }
  get chosen(): string | null { return this.#chosen; }
  /** Read the texts and the words of the chosen part of speech. */
  #read(): void {
    const row = this.#row(), comparison = this.#comparison, serial = this.#serial;
    if (!row || !comparison || this.#parts.has(row.upos)) return;
    void this.#build.ask(() => queryKeynessPart({ comparison: comparison.query, upos: row.upos }, this.#build.config)).then((part) => {
      if (serial !== this.#serial) return;
      this.#parts.set(row.upos, part);
      if (this.#chosen === row.upos) { this.#renderSide(); this.#renderDetail(); }
    }).catch((error) => { if (serial === this.#serial) { this.#failed = String(error); this.#render(); } });
  }
  /** The key words have arrived or changed. */
  marked(): void { if (this.#result) this.#renderDetail(); }

  #pick(upos: string): void {
    if (upos === this.#chosen) return;
    this.#chosen = upos; this.#mark(); this.#renderSide(); this.#renderDetail(); this.#read(); this.#changed();
    this.#announcer.textContent = partOfSpeech(upos);
  }
  #mark(): void {
    this.#plot?.rows.forEach((node, upos) => { node.classList.toggle("is-chosen", upos === this.#chosen); node.setAttribute("aria-selected",String(upos===this.#chosen)); });
    this.#stage.querySelectorAll<HTMLElement>("[data-part-row]").forEach((node) => node.setAttribute("aria-selected", String(node.dataset.partRow === this.#chosen)));
  }
  #render(): void {
    this.#views.set(this.#view); this.#save.hidden = this.#view === "table";
    const result = this.#result, comparison = this.#comparison;
    if (!result || !comparison) {
      this.#stage.replaceChildren(html("p", { role: "status" }, this.#failed || (comparison ? "Loading the parts of speech" : "")));
      this.#caption.textContent = ""; this.#detail.replaceChildren(); this.#detail.hidden = true; return;
    }
    const keys = result.rows.filter((row) => row.isKey).length, compared = result.compared;
    const status = result.testAvailable ? `${keys} key parts of speech among ${compared}.`
      : `Marks unavailable pending validation. Rates compared for ${compared} parts of speech.`;
    const excluded = ([["a", comparison.names[0]], ["b", comparison.names[1]]] as const)
      .map(([side, name]) => `${name}: ${whole(result[side].contributingTexts)} of ${whole(result[side].texts)} selected texts, ${whole(result[side].tokens)} annotated parts.`).join(" ");
    const [a, b] = comparison.names, old = this.#plot;
    this.#plot = null; this.#stage.className = `key-stage${this.#view === "differences" ? " key-estimates parts-stage" : ""}`;
    if (this.#view === "table") {
      this.#stage.replaceChildren(this.#table());
      this.#caption.textContent = `${status} Expected: at the rate of ${b}. The differences sum to zero.${excluded ? " " + excluded : ""}`;
    } else {
      const host = html("div", { class: "key-plot-host" }), side = html("div", { class: "key-side-host" });
      this.#stage.replaceChildren(host, side);
      const plot = this.#plot = differencePlot(result, comparison.names, Math.max(300, host.clientWidth || 700), textScale());
      host.append(plot.element); this.#bind(plot);
      if (old && !matchMedia("(prefers-reduced-motion: reduce)").matches) for (const bar of plot.element.querySelectorAll<SVGRectElement>("[data-bar]")) {
        const before = old.element.querySelector<SVGRectElement>(`[data-bar="${bar.dataset.bar}"]`);
        const px = (node: SVGRectElement, name: string): string => `${node.getAttribute(name)}px`;
        if (before) bar.animate([{ x: px(before, "x"), y: px(before, "y"), width: px(before, "width") }, { x: px(bar, "x"), y: px(bar, "y"), width: px(bar, "width") }] as Keyframe[], { duration: 650, easing: "cubic-bezier(.2,.8,.2,1)" });
      }
      this.#caption.textContent = `${status} Bars: occurrences in ${a} above or below those expected at the rate of ${b}. They sum to zero. Thin lines: 95% ratio intervals, transformed to the difference scale at the observed count. ${result.testAvailable ? "Pale: parts of speech that are not key." : "Colour shows the direction of each difference."}${excluded ? " " + excluded : ""}`;
      this.#renderSide();
    }
    this.#mark(); this.#renderDetail();
  }
  #bind(plot: PartsPlot): void {
    const under = (event: Event): string | undefined => (event.target as Element).closest<SVGElement>("[data-part]")?.dataset.part;
    plot.element.addEventListener("click", (event) => { const part = under(event); if (part) this.#pick(part); });
    plot.element.addEventListener("keydown", (event) => {
      const rows = this.#result!.rows, next = stepAlong(rows.findIndex((row) => row.upos === this.#chosen), event.key, rows.length);
      if (next === null) return;
      event.preventDefault(); this.#pick(rows[next].upos);
    });
  }
  #row(): KeynessPartsRow | undefined { return this.#result?.rows.find((row) => row.upos === this.#chosen); }
  #renderSide(): void {
    const host = this.#stage.querySelector<HTMLElement>(".key-side-host"), row = this.#row();
    if (!host || !row || !this.#comparison || !this.#result) return;
    const { names } = this.#comparison, result = this.#result, part = this.#parts.get(row.upos);
    if (!part) { host.replaceChildren(html("h3", {}, `${partOfSpeech(row.upos)} in every text`), html("p", { role: "status" }, "Loading the texts")); return; }
    const plot = html("div", { class: "corpus-plot-area" });
    const target = svg("svg", { class: "key-plot corpus-plot", role: "group", tabindex: 0, "aria-label": `${partOfSpeech(row.upos)}: occurrences and annotated parts of every text` });
    plot.append(target);
    const caption = html("p", { class: "key-caption" });
    host.replaceChildren(html("h3", {}, `${partOfSpeech(row.upos)} in every text`), plot, caption);
    const width = Math.max(280, plot.clientWidth || 400), drawing = textsOfPart(part, row, result, names, width, textScale());
    target.setAttribute("viewBox", `0 0 ${width} ${drawing.height}`); target.append(...drawing.marks);
    const long = ([[result.a.longestShare, names[0]], [result.b.longestShare, names[1]]] as const).filter(([share]) => share >= 1 / 3)
      .map(([share, name]) => ` One text has ${Math.round(share * 100)}% of the annotated parts in ${name}.`).join("");
    caption.textContent = `One dot per text with annotated parts, logarithmic scales. Lines: the rate of each group. Their vertical separation is proportional to the logarithm of the ratio.${row.a===0||row.b===0?" A zero rate has no line on a logarithmic scale.":""}${long}`;
    new PointExplorer({
      target, plot, holds: false, count: () => drawing.points.length,
      point: (index) => { const each = drawing.points[index]; return { x: each.x, y: each.y, word: fileName(each.title), lines: [`${whole(each.occurrences)} in ${whole(each.tokens)} annotated parts${optionalRate(each.occurrences, each.tokens, this.#rate)}`] }; },
      nearest: (x, y) => { let best: number | null = null, least = 14; drawing.points.forEach((point, index) => { const distance = Math.hypot(point.x - x, point.y - y); if (distance < least) { least = distance; best = index; } }); return best; },
      step: (from, key) => stepAlong(from, key, drawing.points.length), openWord: () => {}, announce: (text) => { this.#announcer.textContent = text; },
    });
  }
  #renderDetail(): void {
    const row = this.#row(), comparison = this.#comparison, result = this.#result; this.#detail.hidden = !row;
    if (!row || !comparison || !result) return;
    const side = sideOf(row), [a, b] = comparison.names, own = side === "a" ? a : b, other = side === "a" ? b : a, name = partOfSpeech(row.upos);
    const clear = row.low !== null && (row.low > 1 || row.high! < 1);
    const summary = html("div", { class: "key-summary" }, html("h2", { class: row.difference === 0 ? "neutral" : side }, name),
      html("p", {}, `${whole(row.a)} occurrences in ${a}${optionalRate(row.a, result.a.tokens, this.#rate)}, ${whole(row.expected)} expected at the rate of ${b}${optionalRate(row.b, result.b.tokens, this.#rate)}.`),
      row.low === null ? html("p", {}, row.ratio === null ? "Ratio unavailable. " : `Ratio of first to second: ${row.ratio.toPrecision(3)}. `, "Interval unavailable. ", row.comparisonUnavailable ?? "The rate comparison is unavailable.")
        : clear ? html("p", {}, `The rate in ${own} is `, html("b", { class: side }, `${timesOf(row)} times`), ` the rate in ${other}. `, html("small", {}, `95% interval: ${intervalOf(row)}.`))
          : html("p", {}, `Ratio: ${timesOf(row)}. `, html("small", {}, `95% interval: ${intervalOf(row)}. It includes 1.`)));
    const words = html("div", { class: "part-words" });
    this.#detail.replaceChildren(summary, words);
    const part = this.#parts.get(row.upos);
    if (!part) { words.append(html("p", { role: "status" }, "Loading the words")); return; }
    const { more, fewer } = part;
    const most = Math.max(1, ...[...more, ...fewer].map((each) => Math.abs(each.difference)));
    const column = (title: string, list: typeof more, which: "a" | "b"): HTMLElement => html("div", { class: "part-column" }, html("h3", { class: which }, title),
      ...(list.length ? list.map((each) => {
        const key = this.#isKey(each.word), bar = html("i", { class: `part-word-bar ${which}${key === true ? "" : " is-pale"}` });
        bar.style.setProperty("--part-share", `${Math.abs(each.difference) / most * 100}%`);
        return button("part-word", [html("span", { class: "key-row-word" }, each.word), html("span", { class: "part-word-track" }, bar), html("span", { class: "part-word-count" }, signed(each.difference))],
          () => this.#openWord(each.word), { title: `${each.word}: ${whole(each.a)} occurrences in ${a}, ${whole(each.expected)} expected`, "aria-label": `${each.word}, ${signed(each.difference)}` });
      }) : [html("p", { class: "key-caption" }, "None.")]));
    words.append(html("div", { class: "part-columns" }, column(`More in ${a}`, more, "a"), column(`More in ${b}`, fewer, "b")),
      html("p", { class: "key-caption" }, "The words that make the difference: occurrences above or below those expected. Strong: words marked in the separate Key words comparison, across all parts of speech. Up to 12 words on each side."));
  }
  #table(): HTMLElement {
    const result = this.#result!, [a, b] = this.#comparison!.names, withRate = this.#rate !== "none", per = Number(this.#rate);
    const head = (name: string, cls = ""): HTMLElement => html("th", { class: cls }, name);
    const cell = (value: string, cls = ""): HTMLElement => html("td", { class: cls }, value);
    return html("div", { class: "key-table-wrap" }, html("div", { class: "key-table-scroll", tabindex: 0, role: "region", "aria-label": "Table" },
      html("table", { class: "words-table key-table parts-table" }, html("thead", {}, html("tr", {}, head("Part of speech"), head("More in"),
        head(`Occurrences, ${a}`, "a"), head("Expected"), head("Difference"), head("Ratio"), head("95% interval"), head(`Occurrences, ${b}`, "b"),
        ...(withRate ? [head(`${a}, ${rateLabel(this.#rate)}`, "a"), head(`${b}, ${rateLabel(this.#rate)}`, "b")] : []))),
      html("tbody", {}, ...result.rows.map((row) => html("tr", { "data-part-row": row.upos }, html("td", {}, button("key-row-word", partOfSpeech(row.upos), () => this.#pick(row.upos))),
        cell(row.difference > 0 ? a : row.difference < 0 ? b : "", sideOf(row)), cell(whole(row.a)), cell(whole(row.expected)), cell(signed(row.difference)),
        cell(timesOf(row)), cell(intervalOf(row)), cell(whole(row.b)),
        ...(withRate ? [cell(rate(proportional(row.a, result.a.tokens, per))), cell(rate(proportional(row.b, result.b.tokens, per)))] : [])))))));
  }
}
