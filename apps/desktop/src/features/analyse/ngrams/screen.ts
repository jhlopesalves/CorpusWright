import { summaryExport, placesExport, timeExport, neighboursExport, sequencesExport, formsExport, ngramLinesExport, type NgramsExportQuestion } from "../../result-export/ngrams";
import type { ExportSource } from "../../result-export/types";
import { SITE } from "../../../shared/site";
/** N-grams: the core interprets the field and computes every analytical answer. */
import type { NgramsFieldSegment } from "../../../generated/NgramsFieldSegment";
import type { NgramsFormRow } from "../../../generated/NgramsFormRow";
import type { NgramsLineFilter } from "../../../generated/NgramsLineFilter";
import type { NgramsLineItem } from "../../../generated/NgramsLineItem";
import type { NgramsNeighboursResult } from "../../../generated/NgramsNeighboursResult";
import type { NgramsNeighbourKind } from "../../../generated/NgramsNeighbourKind";
import type { NgramsQueryForms } from "../../../generated/NgramsQueryForms";
import type { NgramsSequenceResult } from "../../../generated/NgramsSequenceResult";
import type { NgramsSequenceSort } from "../../../generated/NgramsSequenceSort";
import type { NgramsSummaryResult } from "../../../generated/NgramsSummaryResult";
import type { NgramsPlacesResult } from "../../../generated/NgramsPlacesResult";
import type { NgramsTimeResult } from "../../../generated/NgramsTimeResult";
import { cancelNgrams, expandConcordanceContext, parseNgramsInput, queryNgramsForms, queryNgramsLines,
  queryNgramsNeighbours, queryNgramsPlaces, queryNgramsSequences, queryNgramsSummary, queryNgramsTime } from "../ipc";
import { AnalysisStates, type AnalysisScreenState, type AnalysisStateActions } from "../states";
import type { Scope } from "../scope/choice";
import type { Build } from "../words/lists";
import { dpPair } from "../corpus/format";
import { button, html, svg } from "../corpus/markup";
import { picker, tabs } from "../fields";
import { saveFigure, figureFile } from "../corpus/save-figure";
import { Reader, type Reading } from "../search/reader";
import { RATES, rateName, type RateChoice } from "../words/names";
import { amount, bar, colour, dispersion, frequency, number, percent, rate, rateText, time } from "./figures";
import { NgramsLines } from "./lines";

export type NgramsTab = "frequency" | "dispersion" | "time" | "neighbours" | "forms" | "concordance" | "statistics" | "sequences";
const VIEWS: ReadonlyArray<readonly [NgramsTab, string]> = [
  ["frequency", "Frequency"], ["dispersion", "Dispersion"], ["time", "Time"], ["neighbours", "Neighbouring words"],
  ["forms", "Forms"], ["concordance", "Concordance"], ["statistics", "Statistics"],
];
export const ngramsTab = (tab: string): NgramsTab => VIEWS.some(([id]) => id === tab) || tab === "sequences" ? tab as NgramsTab : "frequency";

const HELP = {
  en: [
    ["[bring] about, [bring] up", "comparison, up to six"], ["[bring]", "forms linked to this lemma"],
    ["succeed in *ing", "zero or more characters"], ["look * to", "any token (word or number)"], ["make|do a mistake", "either word"],
    ["[pick] ... up", "up to four words between"], ["[step] aside .", "end of the sentence; at the start, its beginning"],
    ["look at @fiction, look at @science", "one subcorpus, or one corpus"],
  ],
  pt: [
    ["[chegar] em, [chegar] a", "comparison, up to six"], ["[chegar]", "forms linked to this lemma"],
    ["olhos de *a", "zero or more characters"], ["olhos * ressaca", "any token (word or number)"], ["em|ao vez de", "either word"],
    ["não ... mais", "up to four words between"], [". de repente", "beginning of the sentence; at the end, its end"],
    ["olhos de @novels, olhos de @stories", "one subcorpus, or one corpus"],
  ],
  fr: [
    ["[aller] à, [aller] en", "comparison, up to six"], ["[aller]", "forms linked to this lemma"],
    ["parler *ment", "zero or more characters"], ["de * en", "any token (word or number)"], ["faire|prendre une décision", "either word"],
    ["ne ... pas", "up to four words between"], [". pourtant", "beginning of the sentence; at the end, its end"],
    ["parler @fiction, parler @science", "one subcorpus, or one corpus"],
  ],
};
const INTERVAL = "A count or rate interval requires at least 20 texts; a ratio interval requires 50 in each group. The calculation leaves out one text at a time and measures the resulting variation. No interval is shown for zero variation or an undefined rate.";
const BOUNDARIES = "A sequence does not cross punctuation. Search crosses it. A lemma is the dictionary form of a word. A query matches forms linked to their most frequent annotated lemma. The Forms view lists the forms found; some occurrences may have another lemma.";
const METHODS: Record<NgramsTab, string> = {
  frequency: INTERVAL + " Expected: the occurrences that a subcorpus would have if the phrase were spread evenly over the tokens. A ratio interval uses paired deletions for identical groups and separate deletions for groups with no texts in common. Overlapping groups that differ have no ratio interval.",
  dispersion: "The marks give the places of occurrences in the corpus. The width is the number of tokens. DP compares each text's share of the occurrences with its share of the tokens. Rare sequences can have high DP under random placement alone. The mean under random placement is in parentheses.",
  time: INTERVAL + " Expected: the occurrences that a period would have if the phrase were spread evenly over the tokens. Grey bars: tokens of each period. With a rate, periods with fewer than 1,500 tokens are left out, and smoothing gives the mean of the period and its neighbours, weighted by tokens.",
  neighbours: "Next word includes the adjacent token, punctuation or a sentence boundary. Up to 5 counts lemmas (or forms without annotation) within five tokens in the same sentence. Stopwords are excluded and each neighbour counts once per occurrence of the phrase. A comparison orders neighbours by G², a measure of how the occurrence shares differ, without testing each neighbour. A neighbour must occur in at least two texts for a comparison, but not for a single phrase.",
  forms: "The sequences of words that each query finds.",
  concordance: "The lines are shown in pages, in corpus order or by the three words of the left or right context.",
  statistics: INTERVAL + " Expected, in a subcorpus: the occurrences that it would have if the phrase were spread evenly over the tokens. Ratio: the rate of the phrase divided by the rate of the first one. A ratio interval uses paired deletions for identical groups and separate deletions for groups with no texts in common. Overlapping groups that differ have no ratio interval. MI is the binary logarithm of observed over expected; logDice is 14 plus the binary logarithm of the Dice coefficient. Both are given for two words side by side, and their expected number assumes that they are independent.",
  sequences: "Consecutive words of one text. A sequence does not cross punctuation or the end of a paragraph. DP is Gries's deviation of proportions, not normalised: 0 means occurrences follow the lengths of the texts; higher values indicate concentration. Rare sequences can have high DP under random placement alone. The mean under random placement is in parentheses.",
};

export interface NgramsState extends AnalysisScreenState {
  run: number;
  build: Build;
  scope: Scope;
  project: string;
  annotation: string;
  dated?: boolean;
  local?: boolean;
  playground?: boolean;
  group?: string;
  primary?: string;
}
export interface NgramsActions extends AnalysisStateActions {
  annotate(): void;
  location?(query: string, tab: NgramsTab): void;
  read?(item: NgramsLineItem): ReturnType<typeof expandConcordanceContext>;
  attribution?(item: NgramsLineItem): Reading["source"];
}
export interface Settings {
  tab: NgramsTab;
  measure: "occurrences" | "range";
  per: RateChoice;
  after: boolean;
  wide: boolean;
  focus: number;
  bars: "share" | "g2" | "ratio";
  period: number;
  smoothing: number;
  sort: "order" | "left" | "right";
  length: number;
  minimum: number;
  stop: boolean;
  sequenceSort: NgramsSequenceSort;
}
const defaults = (): Settings => ({ tab: "frequency", measure: "occurrences", per: "none", after: true, wide: true, focus: 0,
  bars: "share", period: 10, smoothing: 0, sort: "order", length: 3, minimum: 5, stop: false, sequenceSort: "count" });

type SideFilter = { index: number | null; filter: NgramsLineFilter; title: string };
type FigureAnswer = NgramsPlacesResult | NgramsTimeResult | NgramsNeighboursResult;
const isFigure = (tab: NgramsTab): boolean => ["frequency", "dispersion", "time", "neighbours"].includes(tab);
const validQueries=(summary:NgramsSummaryResult):number[]=>summary.queries.flatMap((q,i)=>q.requiresAnnotation||q.invalidReason||q.noMatchingSubcorpus?[]:[i]);

const plural = (count: number, name: string): string => `${number(count)} ${name}${count === 1 ? "" : "s"}`;
const signed = (value: number): string => `${value < 0 ? "−" : "+"}${Math.abs(value).toFixed(1)}`;

export class NgramsScreen {
  readonly #states: AnalysisStates;
  readonly #actions: NgramsActions;
  #settings = defaults();
  #page: NgramsPage | null = null;
  #waiting: { query: string; tab: NgramsTab } | null = null;
  #run = -1;

  constructor(root: HTMLElement, actions: NgramsActions) {
    this.#actions = actions;
    this.#states = new AnalysisStates(root, actions, () => { this.#page?.close(); this.#page = null; });
  }
  reset(): void {
    this.#page?.close(); this.#page = null; this.#run = -1; this.#settings = defaults(); this.#waiting = null;
  }
  setQuery(query: string, tab: NgramsTab): void { this.#waiting = { query, tab }; }
  exportSource() { return this.#page?.exportSource()??null; }
  focusQuery(): void { this.#page?.focus(); }
  key(event: KeyboardEvent): boolean { return this.#page?.key(event) ?? false; }
  render(state: NgramsState): void {
    if (!this.#states.render(state)) return;
    if (!this.#page || this.#run !== state.run) {
      const page = new NgramsPage(this.#settings, state, this.#actions);
      this.#states.replace("ngrams", page.element);
      this.#page = page; this.#run = state.run;
    }
    this.#page.render(state, this.#waiting);
    this.#waiting = null;
  }
}

class NgramsPage {
  readonly element: HTMLElement;
  readonly #actions: NgramsActions;
  readonly #settings: Settings;
  readonly #query = html("input", { type: "text", maxlength: 200, autocomplete: "off", spellcheck: "false", "aria-label": "Phrases", placeholder: "Phrase, phrase" });
  readonly #mirror = html("div", { class: "ngrams-mirror", "aria-hidden": "true" });
  readonly #help = html("div", { class: "ngrams-help", id: "ngrams-help", hidden: true });
  readonly #legend = html("div", { class: "ngrams-legend", role: "status" });
  readonly #tabs = html("div", { class: "ngrams-tabs" });
  readonly #tools = html("div", { class: "ngrams-tools" });
  readonly #stage = html("div", { class: "ngrams-stage" });
  readonly #view = html("section", { class: "ngrams-result", id: "ngrams-panel", role: "tabpanel" });
  readonly #method = html("div", { class: "ngrams-method", hidden: true });
  readonly #side = html("aside", { class: "ngrams-side", hidden: true, "aria-label": "Concordance lines" });
  readonly #reader: Reader;
  readonly #helpButton: HTMLButtonElement;
  #state: NgramsState;
  #lastScope: Scope | null = null;
  #annotation = "";
  #summary: NgramsSummaryResult | null = null;
  #export: ExportSource | null = null;
  #data: FigureAnswer | null = null;
  #drawing: SVGSVGElement | null = null;
  #generation = 0;
  #parseGeneration = 0;
  #timer = 0;
  #lines: NgramsLines[] = [];
  #sideFilter: SideFilter | null = null;
  #closed = false;
  #opened = false;
  #input = "";
  #tabKey = "";
  #observer: ResizeObserver;
  #sequenceOffset = 0;
  #formsOffset = 0;

  constructor(settings: Settings, state: NgramsState, actions: NgramsActions) {
    this.#state = state; this.#settings = settings; this.#actions = actions;
    this.#query.className = "ngrams-query corpus-text";
    const mark = this.#helpButton = button("ngrams-help-button", "?", () => this.#toggleHelp(this.#help.hidden),
      { "aria-label": "Query syntax", "aria-controls": "ngrams-help", "aria-expanded": "false" });
    const form = html("form", { class: "ngrams-field", role: "search" }, this.#mirror, this.#query, mark, this.#help);
    form.addEventListener("submit", event => { event.preventDefault(); this.#commit(); });
    this.#query.addEventListener("input", () => {
      this.#mirror.textContent = this.#query.value;
      this.#syncScroll();
      void this.#parse();
      // The previous answers never stand beneath a changed field, even during the debounce.
      void this.#invalidate();
      clearTimeout(this.#timer); this.#timer = window.setTimeout(() => this.#commit(), 700);
    });
    for (const event of ["scroll", "keyup", "select", "click"]) this.#query.addEventListener(event, () => this.#syncScroll());
    this.#reader = new Reader({ project: () => this.#state.project, subcorpus: () => "",
      search: word => this.#set(word), close: () => this.#reader.close() });
    this.#stage.append(this.#view, this.#side, this.#reader.element);
    this.element = html("div", { class: "ngrams-page" },
      html("div", { class: "ngrams-top" }, form, this.#legend),
      html("div", { class: "ngrams-bench" }, this.#tabs, this.#tools), this.#method, this.#stage);
    this.element.addEventListener("pointerdown", event => {
      if (!(event.target as Element).closest(".ngrams-help, .ngrams-help-button")) this.#toggleHelp(false);
    });
    this.#observer = new ResizeObserver(() => this.#redraw());
    this.#observer.observe(this.#view);
  }

  render(state: NgramsState, waiting: { query: string; tab: NgramsTab } | null): void {
    this.#state = state;
    if (waiting) {
      this.#settings.tab = waiting.tab;
      this.#query.value = waiting.query;
      this.#input = waiting.query;
    }
    const changed = !this.#opened || waiting !== null || this.#lastScope !== state.scope || this.#annotation !== state.annotation;
    this.#opened = true; this.#lastScope = state.scope; this.#annotation = state.annotation;
    if (changed) { void this.#parse(); void this.#run(); }
  }
  exportSource() { return this.#export; }
  #exportQuestion(): NgramsExportQuestion {
    const settings={...this.#settings},scope=this.#state.scope;
    const summary=this.#summary;
    return {settings,scope,summary,input:this.#input,identity:JSON.stringify([this.#state.build.corpusVersion,this.#generation,settings,scope.selection]),
      addressable:scope.ids===null&&!this.#state.group&&JSON.stringify(settings)===JSON.stringify({...defaults(),tab:settings.tab}),
      selectedTexts:summary?.selectedTexts,selectedTokens:summary?.selectedTokens};
  }
  focus(): void { this.#query.focus(); this.#query.select(); }
  key(event: KeyboardEvent): boolean {
    if (event.key === "Escape") {
      if (!this.#help.hidden) { this.#toggleHelp(false); this.#helpButton.focus(); return true; }
      if (this.#reader.isOpen) { this.#reader.close(); return true; }
      if (this.#sideFilter) { this.#closeSide(); return true; }
    }
    if (event.key === "/" && !(event.target as Element).closest("input, select, textarea")) { this.focus(); return true; }
    return false;
  }
  close(): void {
    this.#closed = true; this.#generation++; this.#parseGeneration++; clearTimeout(this.#timer);
    this.#observer.disconnect(); this.#closeLines(); this.#reader.close();
  }
  #syncScroll(): void { this.#mirror.scrollLeft = this.#query.scrollLeft; }
  async #parse(): Promise<void> {
    const generation = ++this.#parseGeneration;
    const input = this.#query.value;
    this.#mirror.parentElement!.dataset.long = input.length > 46 ? "2" : input.length > 30 ? "1" : "0";
    try {
      const parsed = await parseNgramsInput(input);
      if (generation !== this.#parseGeneration || this.#closed) return;
      this.#paintSegments(parsed.segments);
    } catch { if (generation === this.#parseGeneration) this.#mirror.textContent = input; }
  }
  #paintSegments(segments: NgramsFieldSegment[]): void {
    this.#mirror.replaceChildren(...segments.map(segment => html("span", {
      class: `ngrams-segment-${segment.role}`,
      style: segment.queryIndex === null || segment.role !== "queryText" ? null : `color:${colour(Math.min(5, segment.queryIndex))}`,
    }, segment.text)), " ");
    this.#syncScroll();
  }
  #toggleHelp(open: boolean): void {
    this.#help.hidden = !open; this.#helpButton.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const language = this.#state.build.language ?? "en";
    const examples = HELP[language as keyof typeof HELP] ?? HELP.en;
    this.#help.replaceChildren(html("dl", {}, ...examples.flatMap(([q, label]) => [
      html("dt", {}, button("corpus-link", q, () => { this.#toggleHelp(false); this.#set(q); })), html("dd", {}, label),
    ])), html("p", {}, "Upper and lower case are counted together. An empty field lists the recurrent sequences of the corpus. / returns to the field."));
  }
  #set(input: string): void {
    this.#query.value = input; void this.#parse(); this.#commit();
  }
  #commit(): void {
    clearTimeout(this.#timer); this.#input = this.#query.value;
    this.#settings.focus = 0; this.#formsOffset = 0; this.#sequenceOffset = 0;
    this.#closeSide(); void this.#run();
  }
  #invalidate(): Promise<void> {
    this.#generation++; const cancelled = cancelNgrams().catch(() => {});
    this.#export = null; this.#summary = null; this.#data = null; this.#drawing = null; this.#closeLines();
    this.#reader.close(); this.#side.hidden = true; this.#side.replaceChildren(); this.#stage.classList.remove("is-open");
    this.#view.replaceChildren(); this.#legend.textContent = "Counting";
    return cancelled;
  }
  #closeLines(): void { this.#lines.forEach(lines => lines.close()); this.#lines = []; }
  #closeSide(): void { this.#lines.filter(lines => this.#side.contains(lines.element)).forEach(lines => lines.close()); this.#sideFilter = null; this.#side.hidden = true; this.#side.replaceChildren(); this.#stage.classList.remove("is-open"); this.#reader.close(); }
  #current(generation: number): boolean { return !this.#closed && generation === this.#generation; }
  get #base() { return { input: this.#input, selection: this.#state.scope.selection }; }
  #request<T>(ask: (version: number, config: Build["config"]) => Promise<T>): Promise<T> {
    const { build } = this.#state; return build.ask(() => ask(build.corpusVersion, build.config));
  }
  async #run(): Promise<void> {
    const cancelled = this.#invalidate(); this.#sideFilter = null;
    const generation = this.#generation;
    const empty = !this.#input.trim();
    if (empty) this.#settings.tab = "sequences";
    else if (this.#settings.tab === "sequences") this.#settings.tab = "frequency";
    this.#frame(empty);
    try {
      await cancelled;
      if (!this.#current(generation)) return;
      if (empty) {
        const answer = await this.#request((v,c) => queryNgramsSequences({
          selection: this.#state.scope.selection, length: this.#settings.length, minimumTexts: this.#settings.minimum,
          includeStopwordsOnly: this.#settings.stop, sort: this.#settings.sequenceSort, offset: this.#sequenceOffset, limit: 100,
        },v,c));
        if (!this.#current(generation)) return;
        this.#legend.textContent = "";
        this.#sequences(answer);
        const question=this.#exportQuestion(), settings=question.settings, selection=question.scope.selection;
        this.#export=answer.totalSequences?sequencesExport(question,answer,(offset,limit)=>this.#request((v,c)=>queryNgramsSequences({
          selection,length:settings.length,minimumTexts:settings.minimum,includeStopwordsOnly:settings.stop,sort:settings.sequenceSort,offset,limit},v,c))):null;
        return;
      }
      const summary = await this.#request((v,c) => queryNgramsSummary(this.#base,v,c));
      if (!this.#current(generation)) return;
      this.#summary = summary; this.#paintSegments(summary.segments);
      if (this.#settings.tab === "time" && !this.#dated) this.#settings.tab = "frequency";
      this.#frame(false); this.#showLegend(summary);
      if (summary.queries.every(q => q.requiresAnnotation || q.invalidReason || q.noMatchingSubcorpus)) return;
      switch (this.#settings.tab) {
        case "frequency": this.#redraw(); this.#export=summaryExport(this.#exportQuestion()); break;
        case "statistics": this.#statistics(summary); this.#export=summaryExport(this.#exportQuestion()); break;
        case "dispersion": {
          const data = await this.#request((v,c) => queryNgramsPlaces({ ...this.#base, bins: Math.max(290, Math.round(this.#view.clientWidth)) },v,c));
          if (this.#current(generation)) {
            this.#data = data; this.#redraw();
            const question=this.#exportQuestion(), base={...this.#base};
            this.#export=placesExport(question,()=>this.#request((v,c)=>queryNgramsPlaces({...base,bins:1000},v,c)));
          } break;
        }
        case "time": {
          const data = await this.#request((v,c) => queryNgramsTime({ ...this.#base, periodYears: this.#settings.period },v,c));
          if (this.#current(generation)) { this.#data = data; this.#redraw(); this.#export=timeExport(this.#exportQuestion(),data); } break;
        }
        case "neighbours": {
          const valid=validQueries(summary);
          if(!valid.includes(this.#settings.focus))this.#settings.focus=valid[0];
          const data = await this.#request((v,c) => queryNgramsNeighbours({ ...this.#base,
            input:valid.map(i=>summary.queries[i].text).join(", "), after: this.#settings.after,
            wide: this.#settings.wide, focus: valid.indexOf(this.#settings.focus) },v,c));
          if (this.#current(generation)) { this.#data = data; this.#neighbours(data); this.#export=neighboursExport(this.#exportQuestion(),data); } break;
        }
        case "forms": {
          const data = await this.#request((v,c) => queryNgramsForms({ ...this.#base, offset: this.#formsOffset, limit: 24 },v,c));
          if (this.#current(generation)) {
            this.#forms(data.queries);const base={...this.#base};
            this.#export=formsExport(this.#exportQuestion(),data.queries,async(offset,limit)=>(await this.#request((v,c)=>queryNgramsForms({...base,offset,limit},v,c))).queries);
          } break;
        }
        case "concordance": {
          await this.#showLines(this.#view, null, generation);
          if(this.#current(generation)){
            const base={...this.#base},sort=this.#settings.sort;
            this.#export=ngramLinesExport(this.#exportQuestion(),this.#lines.flatMap(lines=>lines.total===null?[]:[{
              index:lines.index,title:summary.queries[lines.index].text,total:lines.total,
              ask:(offset,limit)=>this.#request((v,c)=>queryNgramsLines({...base,queryIndex:lines.index,filter:null,sort,offset,limit},v,c))
            }]),this.#actions.attribution);
          } break;
        }
      }
    } catch (error) {
      if (this.#current(generation)) this.#legend.replaceChildren(html("p", { role: "alert" }, String(error)));
    } finally {
      if (this.#current(generation) && !this.element.closest(".ngrams-view")?.classList.contains("hidden")) this.#actions.location?.(this.#input, this.#settings.tab);
    }
  }
  get #dated(): boolean { return this.#state.dated === true || this.#summary?.datesComparable === true; }
  #frame(empty: boolean): void {
    const settings = this.#settings;
    const views: ReadonlyArray<readonly [NgramsTab,string]> = empty ? [["sequences","Recurrent sequences"]] : VIEWS.filter(([id]) => id !== "time" || this.#dated);
    const key = views.map(([id]) => id).join();
    if (key !== this.#tabKey) {
      this.#tabKey = key;
      this.#tabs.replaceChildren(tabs("Results", views, "ngrams-panel", tab => { settings.tab = tab; this.#closeSide(); void this.#run(); }).element);
    }
    for (const tab of this.#tabs.querySelectorAll<HTMLButtonElement>("[role=tab]")) {
      const selected = tab.dataset.tab === settings.tab;
      tab.setAttribute("aria-selected", String(selected)); tab.tabIndex = selected ? 0 : -1;
    }
    this.#view.setAttribute("aria-labelledby", `ngrams-panel-tab-${settings.tab}`);
    const control = <T extends string>(label: string, options: ReadonlyArray<readonly [T,string]>, value: T, change: (value: T) => void): HTMLElement =>
      picker(label, options, value, v => { change(v); void this.#run(); }).element;
    const ratePicker = (): HTMLElement => control("Rate", RATES, settings.per, v => { settings.per = v; });
    const controls: HTMLElement[] = [];
    switch (settings.tab) {
      case "frequency": controls.push(control("Measure", [["occurrences","occurrences"],["range","share of the texts"]],settings.measure,v=>{settings.measure=v;}));
        if (settings.measure === "occurrences") controls.push(ratePicker());
        break;
      case "statistics": controls.push(ratePicker()); break;
      case "neighbours": {
        const queries = this.#summary?.queries ?? [];
        const active=this.#summary?validQueries(this.#summary):[];
        if(active.length&&!active.includes(settings.focus))settings.focus=active[0];
        if (active.length > 2) controls.push(control("Phrase", active.map(i=>[String(i),queries[i].text]),String(settings.focus),v=>{settings.focus=Number(v);}));
        if (active.length > 1) controls.push(control("Position", [["after","after"],["before","before"]],settings.after?"after":"before",v=>{settings.after=v==="after";}));
        controls.push(control("Words", [["wide","up to 5, no stopwords"],["next","next word"]],settings.wide?"wide":"next",v=>{settings.wide=v==="wide";}));
        if (active.length > 1) controls.push(control("Bars", [["share","share"],["g2","G²"],["ratio","log ratio"]],settings.bars,v=>{settings.bars=v;}));
        break;
      }
      case "time": controls.push(control("Period", [["5","5 years"],["10","10 years"],["20","20 years"]],String(settings.period),v=>{settings.period=Number(v);}), ratePicker());
        if (settings.per !== "none") controls.push(control("Smoothing", [["0","none"],["1","1 period"],["2","2 periods"]],String(settings.smoothing),v=>{settings.smoothing=Number(v);})); break;
      case "concordance": controls.push(control("Sort", [["order","corpus order"],["right","right context"],["left","left context"]],settings.sort,v=>{settings.sort=v;})); break;
      case "sequences": controls.push(control("Length", ["2","3","4","5"].map(n=>[n,`${n} words`]),String(settings.length),v=>{settings.length=Number(v);this.#sequenceOffset=0;}),
        control("Minimum", ["1","2","5","10","20"].map(n=>[n,`${n} texts`]),String(settings.minimum),v=>{settings.minimum=Number(v);this.#sequenceOffset=0;}),
        control("Stopwords only", [["exclude","exclude"],["retain","retain"]],settings.stop?"retain":"exclude",v=>{settings.stop=v==="retain";this.#sequenceOffset=0;}), ratePicker()); break;
    }
    if (isFigure(settings.tab)) controls.push(button("corpus-link", "Save SVG", () => this.#save(), { "aria-label": "Save SVG" }));
    controls.push(button("corpus-link", "Method", () => {
      this.#method.hidden = !this.#method.hidden;
      this.#tools.querySelector("[data-method]")?.setAttribute("aria-expanded",String(!this.#method.hidden));
    }, { "data-method": "", "aria-expanded": String(!this.#method.hidden) }));
    this.#method.replaceChildren(html("p", {}, METHODS[settings.tab]), html("p", {}, BOUNDARIES),
      html("p", {}, html("a", { class: "corpus-link", href: SITE + "concepts/overview.html#n-grams", target: "_blank", rel: "noopener" }, "Methods: N-grams"),
        " and ", html("a", { class: "corpus-link", href: SITE + "concepts/validation.html#validation-ngrams", target: "_blank", rel: "noopener" }, "Validation: N-grams")));
    if(this.#state.group) this.#method.append(html("p",{}, "The text selection is for the open corpus. Subcorpus and corpus filters apply across the selected corpora."));
    const focused = document.activeElement?.closest("label")?.textContent;
    this.#tools.replaceChildren(...controls);
    if (focused) [...this.#tools.querySelectorAll("label")].find(label=>label.textContent === focused)?.querySelector("select")?.focus();
  }
  #showLegend(summary: NgramsSummaryResult): void {
    this.#legend.classList.toggle("is-many", summary.queries.length > 2);
    this.#legend.replaceChildren(...summary.queries.map((q,i) => html("p", {},
      html("b", { style: `color:${colour(i)}` }, q.text), " ",
      q.requiresAnnotation ? html("small", {}, this.#state.local ? "Lemmas and parts of speech are available in the desktop application." : this.#state.playground && this.#state.annotation==="loading" ? "Downloading lemmas" : "Lemmas require annotation",
        this.#state.local || (this.#state.playground && this.#state.annotation==="loading") ? null : button("corpus-link", this.#state.playground ? "Try again" : "Annotate corpus", this.#actions.annotate))
      : q.noMatchingSubcorpus ? html("small", {}, "No subcorpus with this name")
      : q.invalidReason ? html("small", {}, q.invalidReason)
      : `${number(q.stats.count)} ${q.stats.count === 1 ? "occurrence" : "occurrences"}${summary.queries.length > 2 ? "" : ` in ${number(q.stats.texts)} of ${number(q.stats.baseTexts)} texts${q.stats.contributingTexts===q.stats.baseTexts?"":` (${number(q.stats.contributingTexts)} with tokens)`}`}`)));
    if (summary.omittedQueries) this.#legend.append(html("small", {}, `${number(summary.omittedQueries)} further ${summary.omittedQueries === 1 ? "query" : "queries"} not counted.`));
    if (summary.queries.length === 1 && !summary.queries[0].requiresAnnotation) {
      const q = summary.queries[0].stats;
      this.#legend.append(html("small", {}, [plural(q.baseTokens, "token"), rateText(q.ratePerMillion, this.#settings.per), q.dp === null ? "" : `DP ${dpPair(q.dp, q.randomDp)}`].filter(Boolean).join(", ")));
    }
  }
  #redraw(): void {
    const summary = this.#summary;
    if (!summary || !this.#view.clientWidth) return;
    const width = this.#view.clientWidth - 2 * Math.max(16, Math.min(48, this.element.clientWidth * .032));
    let drawing: SVGSVGElement | null = null;
    let caption = "";
    switch (this.#settings.tab) {
      case "frequency": {
        const { measure, per } = this.#settings;
        drawing = frequency(summary, width, { of: measure, per });
        caption = measure === "range" ? "Texts with the phrase, as a share of the texts."
          : per === "none" ? `Occurrences, with 95% intervals.${summary.rows.length ? ` Upright line: occurrences expected from the tokens of each ${summary.multiCorpus ? "corpus" : "subcorpus"}. The ${summary.multiCorpus ? "corpora are" : "subcorpora are"} on a scale of their own.` : ""}`
          : `Occurrences ${rateName(per)} tokens, with 95% intervals. The first column gives the occurrences.`;
        break;
      }
      case "dispersion": if (this.#data && "series" in this.#data) { drawing=dispersion(summary,this.#data,width); caption="Each mark gives a place in the corpus."; } break;
      case "time": if(this.#data && "periodYears" in this.#data) { const { per, smoothing } = this.#settings; drawing=time(summary,this.#data,width,smoothing,per); caption=`${per === "none" ? "Occurrences, with 95% intervals, by date of the texts. Broken line: occurrences expected from the tokens of each period." : `Occurrences ${rateName(per)} tokens${smoothing ? "" : ", with 95% intervals"}, by date of the texts.`} Grey: tokens of each period. Intervals use texts with tokens.${this.#data.undatedTexts ? ` ${plural(this.#data.undatedTexts, "text")} without a year.` : ""}`; } break;
    }
    if (!drawing) return;
    this.#drawing = drawing;
    const share = summary.shareOfFirst;
    const first = share && share.share >= .5;
    const division = this.#settings.tab === "frequency" && share ? html("p",{class:"ngrams-say"},
      html("span",{style:`color:${colour(first?0:1)}`},summary.queries[first?0:1].text),
      `: ${percent(first?share.share:1-share.share)} of the ${number(summary.queries[0].stats.count+summary.queries[1].stats.count)} occurrences of the two (95% interval: ${percent(first?share.low:1-share.high)} to ${percent(first?share.high:1-share.low)}).`,
      share.low<=.5&&share.high>=.5?" The interval includes 50%, so the frequencies do not separate them.":"") : null;
    this.#view.replaceChildren(...(division ? [division] : []), drawing, html("p",{class:"ngrams-caption"},caption));
  }
  #save(): void {
    if (!this.#drawing) return;
    const drawing = this.#drawing;
    const [, , width, height] = (drawing.getAttribute("viewBox") ?? "0 0 800 400").split(" ").map(Number);
    const title = drawing.getAttribute("aria-label") ?? "N-grams";
    void saveFigure(title, () => figureFile(this.element, {width,height,marks:[...drawing.querySelectorAll<SVGElement>(":scope > :not(title)")],points:[]},
      {title,caption:this.#view.querySelector(".ngrams-caption")?.textContent??""},1));
  }
  #table(columns: (string | HTMLElement)[], rows: (string | HTMLElement)[][]): HTMLElement {
    return html("div", {class:"ngrams-scroll"}, html("table",{},
      html("thead",{},html("tr",{},...columns.map(c=>html("th",{scope:"col"},c)))),
      html("tbody",{},...rows.map(row=>html("tr",{},...row.map(c=>html("td",{},c)))))));
  }
  #statistics(summary: NgramsSummaryResult): void {
    const interval = (low:number|null,high:number|null,format:(x:number)=>string):string => low===null||high===null?"":`${format(low)} to ${format(high)}`;
    const decimal=(value:number)=>value.toFixed(2);
    const queries=summary.queries;
    const more = queries.length>1;
    const pair = queries.some(q=>q.pair);
    const per=this.#settings.per;
    const base=per==="none"?0:Number(per)/1e6;
    const columns=["Phrase","Occurrences","95% interval",...(per==="none"?[]:[rateName(per).replace("per","Per"),"95% interval"]),"Texts","Share of texts","DP (random mean)",
      ...(more?["Ratio to the first","95% interval"]:[]),...(pair?["Expected","MI","logDice"]:[])];
    this.#view.replaceChildren(this.#table(columns,queries.map((q,i)=>{
      const s=q.stats,t=q.ratioToFirst,p=q.pair;
      const invalid=q.requiresAnnotation||q.invalidReason||q.noMatchingSubcorpus;
      const occurrences=(perMillion:number|null)=>perMillion===null?null:s.count*perMillion/s.ratePerMillion;
      const values=invalid?Array<string>(per==="none"?5:7).fill(""):[number(s.count),interval(occurrences(s.lowPerMillion),occurrences(s.highPerMillion),amount),
        ...(per==="none"?[]:[rate(s.ratePerMillion*base),interval(s.lowPerMillion,s.highPerMillion,v=>rate(v*base))]),
        `${number(s.texts)} of ${number(s.baseTexts)}${s.contributingTexts===s.baseTexts?"":` (${number(s.contributingTexts)} with tokens)`}`,percent(s.baseTexts?s.texts/s.baseTexts:0),dpPair(s.dp,s.randomDp)];
      return [html("span",{style:`color:${colour(i)}`},q.text),...values,
        ...(more?[t?decimal(t.ratio):"",t?interval(t.low,t.high,decimal):""]:[]),...(pair?[p?decimal(p.expected):"",p?decimal(p.mi):"",p?decimal(p.logDice):""]:[])];
    })),html("h3",{class:"ngrams-heading"},`Occurrences by ${summary.multiCorpus?"corpus":"subcorpus"}`),
    this.#table(["","Tokens",...queries.map((q,i)=>html("span",{style:`color:${colour(i)}`},q.text))],[
      ...(summary.multiCorpus?[{name:"All corpora",tokens:summary.rows.reduce((sum,row)=>sum+row.tokens,0),queries:queries.map(q=>q.stats)}]:[]),
      ...summary.rows].map(row=>[row.name,number(row.tokens),...row.queries.map((q,i)=>validQueries(summary).includes(i)?q.baseTokens?`${number(q.count)} (${[...(row.name==="All corpora"?[]:[`${amount(summary.queries[i].stats.count*q.baseTokens/summary.queries[i].stats.baseTokens)} expected`]),...(per==="none"?[]:[rateText(q.ratePerMillion,per)])].join(", ")})`.replace(" ()",""):"":"")])));
  }
  #pager(offset:number,total:number,limit:number,change:(value:number)=>void):HTMLElement {
    return html("p",{class:"ngrams-paging",hidden:total<=limit},button("corpus-link","Previous",()=>change(offset-limit),{disabled:offset===0}),
      html("span",{},total?`${offset+1} to ${Math.min(offset+limit,total)} of ${number(total)}`:""),
      button("corpus-link","Next",()=>change(offset+limit),{disabled:offset+limit>=total}));
  }
  #sequences(data:NgramsSequenceResult):void {
    const per=this.#settings.per;
    const sortable=(key:NgramsSequenceSort,label:string)=>button("corpus-link",label,()=>{this.#settings.sequenceSort=key;this.#sequenceOffset=0;void this.#run();});
    const table=this.#table(["Sequence",sortable("count","Occurrences"),sortable("texts","Texts"),sortable("dp","DP (random mean)"),...data.groups.map((name,g)=>html("span",{class:"ngrams-group"},name,html("small",{},plural(data.groupTokens[g],"token"))))],
      data.rows.map(r=>[button("corpus-link",r.text,()=>this.#set(r.text)),number(r.count),number(r.texts),dpPair(r.dp,r.randomDp),...r.groupCounts.map((count,g)=>per==="none"||!count?number(count):`${number(count)} (${rate(count/data.groupTokens[g]*Number(per))})`)]));
    this.#view.replaceChildren(...(this.#state.group?[html("h3",{class:"ngrams-heading"},this.#state.primary??"")]:[]),table,html("p",{class:"ngrams-caption"},`${plural(data.totalSequences,"sequence")} in ${this.#settings.minimum} texts or more. ${data.groups.length?`Subcorpora: occurrences${per==="none"?"":`, and in brackets ${rateName(per)} tokens`}.`:""}`),
      this.#pager(data.offset,data.totalSequences,data.limit,offset=>{this.#sequenceOffset=offset;void this.#run();}));
  }
  #forms(forms:NgramsQueryForms[]):void {
    const summary=this.#summary!;
    const render=(r:NgramsFormRow,i:number,max:number)=>button("ngrams-form",[
      html("span",{class:"ngrams-word"},r.text),html("span",{},bar(r.count,max,i),number(r.count))],
      ()=>this.#openSide({index:i,title:r.text,filter:{form:r.text,neighbourKind:null,neighbourWord:null,after:true,wide:false}}),{title:`${number(r.texts)} texts`});
    const columns=forms.map((form,i)=>html("section",{},html("h3",{style:`color:${colour(i)}`},summary.queries[i].text),
      ...(validQueries(summary).includes(i)?[...form.rows.map(row=>render(row,i,form.rows[0]?.count??1)),html("p",{class:"ngrams-caption"},plural(form.totalForms,"form"))]:[])));
    this.#view.replaceChildren(html("div",{class:"ngrams-forms"},...columns),
      this.#pager(this.#formsOffset,Math.max(0,...forms.map(f=>f.totalForms)),24,offset=>{this.#formsOffset=offset;void this.#run();}));
  }
  #neighbours(data:NgramsNeighboursResult):void {
    const settings=this.#settings,summary=this.#summary!,active=validQueries(summary);
    const word=(kind:NgramsNeighbourKind,name:string)=>kind==="word"?name:kind==="endOfSentence"?"end of sentence":kind==="startOfSentence"?"start of sentence":"punctuation";
    const select=(kind:NgramsNeighbourKind,name:string,after:boolean)=>this.#openSide({index:null,title:word(kind,name),filter:{form:null,neighbourKind:kind,neighbourWord:name,after,wide:settings.wide}});
    const maximum=Math.max(1,...data.before.map(w=>w.count),...data.after.map(w=>w.count));
    if(active.length===1) {
      const side=(after:boolean)=>html("section",{},html("h3",{},after?"After":"Before"),
        ...(after?data.after:data.before).map(w=>{
          const label=html("span",{class:"ngrams-word"},word(w.kind,w.word));
          const marks=html("span",{},...(after?[bar(w.count,maximum,active[0]),number(w.count)]:[number(w.count),bar(w.count,maximum,active[0])]));
          return button("ngrams-near",after?[label,marks]:[marks,label],()=>select(w.kind,w.word,after),{title:`${number(w.texts)} texts`});
        }));
      this.#view.replaceChildren(html("div",{class:"ngrams-duo"},side(false),side(true)));
    } else {
      const focus=settings.focus,other=active.length===2?active.find(i=>i!==focus)!:5;
      const max=Math.max(1e-9,...data.words.flatMap(w=>settings.bars==="share"?[w.focusShare,w.otherShare]:[settings.bars==="g2"?w.g2:Math.abs(w.logRatio)]));
      const row=data.words.map(w=>{
        const left=w.focusShare>=w.otherShare;
        const value=settings.bars==="g2"?w.g2:Math.abs(w.logRatio);
        const label=settings.bars==="g2"?w.g2.toFixed(1):signed(w.logRatio);
        return button("ngrams-fly",[
          html("span",{},...(settings.bars==="share"?[w.focusCount?number(w.focusCount):"",bar(w.focusShare,max,focus)]:left?[label,bar(value,max,focus)]:[])),
          html("span",{class:"ngrams-word"},word(w.kind,w.word)),
          html("span",{},...(settings.bars==="share"?[bar(w.otherShare,max,other),w.otherCount?number(w.otherCount):""]:!left?[bar(value,max,other),label]:[])),
        ],()=>select(w.kind,w.word,settings.after),{title:`G² ${w.g2.toFixed(1)}, ${number(w.texts)} texts`});
      });
      this.#view.replaceChildren(html("div",{class:"ngrams-key"},html("span",{style:`color:${colour(focus)}`},summary.queries[focus]?.text??""),html("span"),html("span",{style:`color:${colour(other)}`},active.length===2?summary.queries[other].text:"the others together")),...row);
      if (!row.length) this.#view.append(html("p",{class:"ngrams-none"},"No word occurs beside these phrases in two texts or more."));
    }
    this.#view.append(html("p",{class:"ngrams-caption"},active.length>1?(settings.bars==="share"?"Bars: share of the occurrences of each phrase. Numbers: occurrences.":settings.bars==="g2"?`G² of each word, on the side of the phrase that it ${settings.after?"follows":"precedes"} more often.`:"Log ratio of the two shares: +1 is twice as often, +2 is four times.")+" A word opens its lines.":"A word opens its lines."));
    this.#drawing = this.#neighbourExport(data, summary);
  }
  #neighbourExport(data:NgramsNeighboursResult, summary:NgramsSummaryResult):SVGSVGElement {
    const {focus, bars} = this.#settings,active=validQueries(summary);
    const width = Math.max(320, this.#view.clientWidth);
    const centre = width / 2;
    const room = Math.max(20, centre - 110);
    const marks: SVGElement[] = [];
    const text = (x:number,y:number,label:string,anchor:"start"|"middle"|"end" = "start",fill?:string) =>
      svg("text",{x,y,"text-anchor":anchor,style:fill?`fill:${fill}`:null},label);
    const label = (kind:NgramsNeighbourKind,word:string) => kind==="word"?word:
      kind==="endOfSentence"?"end of sentence":kind==="startOfSentence"?"start of sentence":"punctuation";
    const rect = (x:number,y:number,w:number,index:number) => svg("rect",{x,y,width:Math.max(0,w),height:15,style:`fill:${colour(index)}`,rx:2});
    let length:number;
    if (active.length === 1) {
      length = Math.max(data.before.length,data.after.length);
      const maximum = Math.max(1,...data.before.map(w=>w.count),...data.after.map(w=>w.count));
      marks.push(text(centre-10,18,"Before","end"),text(centre+10,18,"After"));
      for (const [after,words] of [[false,data.before],[true,data.after]] as const) {
        words.forEach((word,i)=>{
          const y=30+i*25, w=word.count/maximum*room*.65;
          const side=after?1:-1;
          const wordX=centre+side*10, barX=centre+side*100;
          marks.push(text(wordX,y+13,label(word.kind,word.word),after?"start":"end"),
            rect(after?barX:barX-w,y,w,active[0]),
            text(after?barX+w+4:barX-w-4,y+13,number(word.count),after?"start":"end"));
        });
      }
    } else {
      length = data.words.length;
      const other = active.length===2?active.find(i=>i!==focus)!:5;
      const value=(w:typeof data.words[number])=>bars==="g2"?w.g2:Math.abs(w.logRatio);
      const max=Math.max(1e-9,...data.words.flatMap(w=>bars==="share"?[w.focusShare,w.otherShare]:[value(w)]));
      marks.push(text(centre-92,18,summary.queries[focus]?.text??"","end",colour(focus)),
        text(centre+92,18,active.length===2?summary.queries[other].text:"the others together","start",colour(other)));
      data.words.forEach((word,i)=>{
        const y=30+i*25,left=word.focusShare>=word.otherShare;
        const a=(bars==="share"?word.focusShare:left?value(word):0)/max*room;
        const b=(bars==="share"?word.otherShare:!left?value(word):0)/max*room;
        const display=bars==="g2"?word.g2.toFixed(1):signed(word.logRatio);
        marks.push(text(centre,y+13,label(word.kind,word.word),"middle"));
        if(a)marks.push(rect(centre-92-a,y,a,focus),text(centre-96-a,y+13,bars==="share"?number(word.focusCount):display,"end"));
        if(b)marks.push(rect(centre+92,y,b,other),text(centre+96+b,y+13,bars==="share"?number(word.otherCount):display));
      });
    }
    return svg("svg",{class:"ngrams-figure",viewBox:`0 0 ${width} ${Math.max(60,36+length*25)}`,"aria-label":"Neighbouring words"},...marks);
  }
  #openSide(side:SideFilter):void {
    if(this.#sideFilter?.title===side.title && this.#sideFilter.index===side.index && this.#sideFilter.filter.after===side.filter.after){this.#closeSide();return;}
    this.#closeSide();
    this.#sideFilter=side;this.#side.hidden=false;this.#stage.classList.add("is-open");
    this.#side.replaceChildren(button("corpus-link","Close the lines",()=>this.#closeSide()));
    void this.#showLines(this.#side,side,this.#generation);
  }
  async #showLines(container:HTMLElement,side:SideFilter|null,generation:number):Promise<void> {
    const queries=this.#summary?.queries??[];
    for(const [index,query] of queries.entries()) {
      if(!this.#current(generation)||side&&this.#sideFilter!==side)return;
      if(query.requiresAnnotation||query.invalidReason||query.noMatchingSubcorpus||(side?.index!=null&&side.index!==index))continue;
      const lines=new NgramsLines({title:side?.title??query.text,multi:this.#summary?.multiCorpus,index,sort:this.#settings.sort,filter:side?.filter??null,
        ask:(offset,limit)=>this.#request((v,c)=>queryNgramsLines({...this.#base,queryIndex:index,filter:side?.filter??null,sort:this.#settings.sort,offset,limit},v,c)),
        report:message=>{if(this.#current(generation)&&(!side||this.#sideFilter===side))this.#legend.textContent=message;},
        read:(item,reading)=>this.#read(item,reading)});
      this.#lines.push(lines);container.append(lines.element);await lines.show();
    }
  }
  #read(item:NgramsLineItem, reading:Reading):void {
    const {row}=item;
    void this.#reader.open({...reading,source:this.#actions.attribution?.(item)},{question:{caseSensitive:false},read:()=>this.#actions.read?this.#actions.read(item):
      this.#request((v,c)=>expandConcordanceContext({documentIndex:row.documentIndex,tokenIndex:row.tokenIndex,nodeTokenLength:row.nodeTokenLength,windowTokens:260},v,c))});
  }
}
