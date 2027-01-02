/**
 * The Search screen: the lines, the collocates and the dispersion of a word or phrase.
 *
 * The page is made once for each build and then stays in place, hidden, while another view is open.
 * The settings of its tabs last for as long as the project is open.
 */
import { GenerationCounter } from "../../../app/generation";
import type { TextSize } from "../corpus/answers";
import { dpPair, counted, texts, whole } from "../corpus/format";
import { button, html } from "../corpus/markup";
import { tabs, type Tabs } from "../fields";
import type { ConcordancePhase, ConcordanceProfile, ConcordanceProgress, ConcordanceResult } from "../ipc";
import type { Scope, Subcorpus } from "../scope/choice";
import { AnalysisStates, type AnalysisScreenState, type AnalysisStateActions } from "../states";
import type { Build } from "../words/lists";
import { askExamples, askSuggestions, SearchAnswers, type SearchQuestion } from "./asks";
import { CollocatesView, initialCollocates, type CollocatesState } from "./collocates-view";
import { DispersionView, initialDispersion, textGroups, type DispersionState } from "./dispersion-view";
import { initialLines, LinesView, type LineSettings } from "./lines-view";
import { QueryField } from "./query-field";
import { Reader, type Reading } from "./reader";
import { mostOccurrences, Strip } from "./strip";

export interface SearchScreenState extends AnalysisScreenState {
  /** Which build of the analysis this is. An annotation leaves it as it was. */
  run: number;
  build: Build;
  scope: Scope;
  subcorpora: readonly Subcorpus[];
  project: string;
}

export interface SearchScreenActions extends AnalysisStateActions {
  /** Every text of the build, in the order of their numbers. */
  texts(): Promise<readonly TextSize[]>;
  /** Choose a subcorpus, or the whole corpus when it is chosen already. */
  chooseSubcorpus(index: number): void;
  /** Go back to a former choice of texts. */
  chooseScope(scope: Scope): void;
  /** Stop the search that is running. */
  cancel(): void;
  location?(query: string, tab: Tab): void;
}

export type Tab = "lines" | "collocates" | "dispersion";
const TABS: ReadonlyArray<readonly [Tab, string]> = [
  ["lines", "Concordance"], ["collocates", "Collocates"], ["dispersion", "Dispersion"],
];
const PANEL = "search-panel";
/** How long a search may take before the screen says how far it is. */
const PATIENCE_MS = 300;
const DP_MEANING = "Deviation of proportions (Gries 2008). 0 means that occurrences are spread in proportion to text length; higher values mean concentration in fewer texts. A rare word can have a high DP under random placement alone. The value in parentheses is the mean under random placement at the same frequency and text lengths.";

interface SearchSettings {
  tab: Tab;
  lines: LineSettings;
  collocates: CollocatesState;
  dispersion: DispersionState;
}

const initialSettings = (): SearchSettings => ({
  tab: "lines", lines: initialLines(), collocates: initialCollocates(), dispersion: initialDispersion(),
});

export class SearchScreen {
  readonly #root: HTMLElement;
  readonly #actions: SearchScreenActions;
  readonly #states: AnalysisStates;
  #settings = initialSettings();
  #page: SearchPage | null = null;
  #run: number | null = null;
  /** A query that came before there was a page for it. */
  #waiting: (Pick<SearchQuestion, "query" | "caseSensitive"> & { tab?: Tab }) | null = null;

  constructor(root: HTMLElement, actions: SearchScreenActions) {
    this.#root = root;
    this.#actions = actions;
    this.#states = new AnalysisStates(root, actions, () => {
      this.#page?.leave();
      this.#page = null;
    });
    // The text size and the corpus typeface change while the results are in view.
    new MutationObserver(() => this.#page?.restyle())
      .observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  }

  /** Forget the settings, for a project that opens or closes. */
  reset(): void {
    this.#settings = initialSettings();
    this.#run = null;
    this.#waiting = null;
  }

  render(state: SearchScreenState): void {
    if (!this.#states.render(state)) return;
    if (state.overview!.totalTokens === 0) {
      if (this.#run !== state.run) this.#states.replace("page", html("div", { class: "corpus-unbuilt" },
        html("h1", { tabindex: -1 }, "Search"),
        html("p", { class: "corpus-lead", role: "status" }, "The analysis has no tokens.")));
      this.#run = state.run;
      return;
    }
    if (!this.#page || this.#run !== state.run) {
      const page = new SearchPage(this.#root, this.#settings, state, this.#actions);
      this.#states.replace("page", ...page.elements);
      this.#page = page;
      this.#run = state.run;
    }
    const waiting = this.#waiting;
    this.#waiting = null;
    this.#page.render(state, waiting);
  }

  /** Search a word or phrase and show its lines. */
  search(query: string, caseSensitive: boolean, tab: Tab = "lines"): void {
    this.#waiting = { query, caseSensitive, tab };
  }

  exportSource() { return this.#page?.exportSource()??null; }

  focusQuery(): void {
    this.#page?.focusQuery();
  }

  progress(progress: ConcordanceProgress): void {
    this.#page?.progress(progress);
  }

  /** The keys that work wherever the focus is. Return whether the key was one of them. */
  key(event: KeyboardEvent): boolean {
    return this.#page?.key(event) ?? false;
  }
}

/** A search that has been answered. */
interface Found {
  question: SearchQuestion;
  answers: SearchAnswers;
  first: ConcordanceResult;
  profile: ConcordanceProfile;
}

class SearchPage {
  readonly elements: HTMLElement[];
  readonly #settings: SearchSettings;
  readonly #actions: SearchScreenActions;
  readonly #requests = new GenerationCounter<"search">();
  readonly #examples = new GenerationCounter<"search-examples">();
  readonly #openings = new GenerationCounter<"search-text">();
  readonly #field: QueryField;
  readonly #answer = html("div", { class: "ask-answer" });
  readonly #said = html("p", { role: "status" });
  readonly #small = html("small");
  readonly #waiting: HTMLElement;
  readonly #amount = html("p");
  readonly #strip: Strip;
  readonly #tabs: Tabs<Tab>;
  readonly #tabsLine: HTMLElement;
  readonly #tools: Record<Tab, HTMLElement>;
  readonly #lines: LinesView;
  readonly #collocates: CollocatesView;
  readonly #dispersion: DispersionView;
  readonly #reader: Reader;
  readonly #stage: HTMLElement;
  readonly #panel: HTMLElement;
  readonly #empty = html("p", { class: "search-empty corpus-text" });
  readonly #announcer = html("p", { class: "corpus-announcer", "aria-live": "polite" });
  exportSource() {
    if(!this.#found||this.#asking||!this.#found.first.totalHits)return null;
    const {first}=this.#found;
    if(this.#settings.tab==="collocates")return this.#collocates.exportSource(first.selectedDocumentsTotal,first.selectedTokensTotal,this.#state.run,first);
    if(this.#settings.tab==="dispersion"&&this.#sizes)return this.#dispersion.exportSource(this.#found.question,this.#sizes,this.#subcorpora,first.selectedDocumentsTotal,first.selectedTokensTotal,this.#state.run,first);
    return this.#settings.tab==="lines"?this.#lines.exportSource(this.#state.subcorpora,this.#state.run):null;
  }
  #state: SearchScreenState;
  #found: Found | null = null;
  /** The search that is on its way. */
  #asking: SearchQuestion | null = null;
  #patience = 0;
  #phase: ConcordancePhase | null = null;
  #read = 0;
  #sizes: readonly TextSize[] | null = null;
  #subcorpora: readonly Subcorpus[] = [];
  /** What the reader was opened from, to give the focus back to it. */
  #readFrom: HTMLElement | SVGElement | null = null;

  constructor(root: HTMLElement, settings: SearchSettings, state: SearchScreenState, actions: SearchScreenActions) {
    this.#settings = settings;
    this.#state = state;
    this.#actions = actions;
    const textScale = (): number => Number(getComputedStyle(root).getPropertyValue("--cw-font-scale")) || 1;
    const announce = (text: string): void => { this.#announcer.textContent = text; };
    this.#field = new QueryField({
      search: (query, caseSensitive) => this.#ask({ query, caseSensitive, scope: this.#state.scope }),
      suggest: (beginning, caseSensitive) => askSuggestions(this.#state.build, this.#state.scope, beginning, caseSensitive),
    });
    this.#waiting = html("div", { hidden: true }, this.#amount, html("small", {}, button("corpus-link", "Cancel", () => this.#cancel())));
    this.#strip = new Strip({ choose: (index) => actions.chooseSubcorpus(index), textScale });
    this.#answer.append(this.#said, this.#small, this.#waiting, this.#strip.save);
    this.#reader = new Reader({
      project: () => this.#state.project,
      subcorpus: (id) => this.#subcorpora.find(({ ids }) => ids.includes(id))?.name ?? "",
      search: (word) => this.#search(word, this.#field.caseSensitive),
      close: () => this.#closeReader(),
    });
    this.#lines = new LinesView(settings.lines, {
      read: (reading) => this.#openReader(reading, null),
      closeReader: () => this.#closeReader(),
      failed: (message) => this.#say(message, ""),
      textScale,
    });
    this.#collocates = new CollocatesView(settings.collocates, {
      showLines: (filter, line) => {
        this.#open("lines");
        this.#lines.filterBy(filter);
        this.#lines.focus();
        if (line !== undefined) this.#lines.pickWhenRead(line);
      },
      lineKeys: () => this.#lines.keys,
      announce,
      textScale,
    });
    this.#dispersion = new DispersionView(settings.dispersion, {
      openText: (id, from) => void this.#openText(id, from),
      announce,
      textScale,
    });
    this.#tabs = tabs("Results", TABS, PANEL, (tab) => this.#open(tab));
    const views = { lines: this.#lines, collocates: this.#collocates, dispersion: this.#dispersion };
    this.#tools = {
      lines: html("div", { class: "view-tools" }, ...views.lines.tools),
      collocates: html("div", { class: "view-tools" }, ...views.collocates.tools),
      dispersion: html("div", { class: "view-tools" }, ...views.dispersion.tools),
    };
    this.#tabsLine = html("div", { class: "view-tabs" }, this.#tabs.element, ...Object.values(this.#tools));
    this.#panel = html("div", { id: PANEL, class: "search-panel", role: "tabpanel" },
      ...Object.values(views).map(({ element }) => element));
    this.#stage = html("div", { class: "search-stage" }, this.#panel, this.#reader.element);
    this.elements = [html("div", { class: "search-page" },
      html("h1", { class: "corpus-announcer", tabindex: -1 }, "Search"),
      html("div", { class: "ask" }, this.#field.element, this.#answer),
      this.#strip.element, this.#tabsLine, this.#stage, this.#empty, this.#announcer)];
    new ResizeObserver(() => this.#strip.draw()).observe(this.#strip.element);
    this.#showResults(false);
  }

  render(state: SearchScreenState, wanted: (Pick<SearchQuestion, "query" | "caseSensitive"> & { tab?: Tab }) | null): void {
    const first = this.#sizes === null;
    this.#state = state;
    if (first) void this.#readTexts();
    if (wanted) {
      this.#search(wanted.query, wanted.caseSensitive, wanted.tab);
      return;
    }
    const present = this.#asking ?? this.#found?.question ?? null;
    if (present && present.scope !== state.scope) {
      this.#ask({ ...present, scope: state.scope });
      return;
    }
    if (state.subcorpora !== this.#subcorpora) {
      this.#subcorpora = state.subcorpora;
      if (this.#found) this.#describe(this.#found);
    }
    if (present === null) this.#drawEmpty();
    else if (this.#found && !this.#asking) this.#resume();
  }

  /** The analysis goes. Nothing that is still on its way is shown. */
  leave(): void {
    this.#requests.next();
    window.clearTimeout(this.#patience);
  }

  focusQuery(): void {
    this.#field.focus();
  }

  /** Measure and draw the results again, in another text size or typeface. */
  restyle(): void {
    if (!this.#found || this.#found.first.totalHits === 0) return;
    this.#lines.restyle();
    this.#reader.centre();
    this.#resume();
  }

  progress({ filesDone, filesTotal, currentPhase }: ConcordanceProgress): void {
    if (!this.#asking || currentPhase === "aggregatingCollocations") return;
    // The lines and the profile are read side by side, so the one that is further on is told.
    if (currentPhase !== this.#phase) {
      if (this.#phase === "searching") return;
      this.#phase = currentPhase;
      this.#read = 0;
    }
    this.#read = Math.max(this.#read, filesDone);
    this.#amount.textContent = `Searching. ${whole(this.#read)} of ${texts(filesTotal)} read.`;
  }

  key(event: KeyboardEvent): boolean {
    if (event.key === "Escape") {
      if (this.#reader.isOpen) this.#closeReader();
      else return this.#settings.tab === "collocates" && this.#collocates.release();
      return true;
    }
    const step = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[event.key] as 1 | -1 | undefined;
    const target = event.target as Element | null;
    if (step === undefined || !this.#found || this.#asking || this.#found.first.totalHits === 0 || this.#settings.tab !== "lines") return false;
    // The arrows scroll a text that has the focus.
    if (event.key.startsWith("Arrow") && target?.closest("article, [role='tablist']")) return false;
    this.#lines.step(step);
    return true;
  }

  async #readTexts(): Promise<void> {
    try {
      this.#sizes = await this.#actions.texts();
    } catch {
      // The texts are asked for again when the screen is next drawn.
      return;
    }
    if (this.#found) this.#showDispersion(this.#found);
  }

  /** Search and show the lines, whichever tab was open. */
  #search(query: string, caseSensitive: boolean, tab: Tab = "lines"): void {
    this.#field.set(query, caseSensitive);
    this.#settings.tab = tab;
    this.#ask({ query: query.trim(), caseSensitive, scope: this.#state.scope });
  }

  #ask(question: SearchQuestion): void {
    this.#actions.location?.(question.query, this.#settings.tab);
    const request = this.#requests.next();
    window.clearTimeout(this.#patience);
    this.#closeReader();
    if (question.query === "") {
      if (this.#asking) this.#actions.cancel();
      this.#asking = null;
      this.#found = null;
      this.#showResults(false);
      this.#say("", "");
      this.#drawEmpty();
      return;
    }
    const answers = new SearchAnswers(question, this.#state.build);
    this.#asking = question;
    this.#phase = null;
    this.#read = 0;
    this.#stage.setAttribute("aria-busy", "true");
    this.#patience = window.setTimeout(() => {
      this.#showResults(false);
      this.#empty.hidden = true;
      if (this.#read === 0) this.#amount.textContent = "Searching.";
      this.#said.hidden = this.#small.hidden = true;
      this.#waiting.hidden = false;
    }, PATIENCE_MS);
    Promise.all([answers.lines(this.#lines.keys, null, 0), answers.profile()]).then(([first, profile]) => {
      if (!this.#requests.isCurrent(request)) return;
      this.#settle();
      this.#found = { question, answers, first, profile };
      this.#draw(this.#found);
    }, (error: unknown) => {
      if (!this.#requests.isCurrent(request)) return;
      this.#settle();
      this.#found = null;
      this.#showResults(false);
      this.#empty.hidden = true;
      this.#say(`${error}`, "");
    });
  }

  /** The search is over, whatever came of it. */
  #settle(): void {
    window.clearTimeout(this.#patience);
    this.#asking = null;
    this.#waiting.hidden = true;
    this.#said.hidden = this.#small.hidden = false;
    this.#stage.removeAttribute("aria-busy");
  }

  /** Give back the former search, with its query, its case and its texts. */
  #cancel(): void {
    this.#requests.next();
    this.#actions.cancel();
    this.#settle();
    const former = this.#found;
    if (!former) {
      this.#say("", "");
      this.#drawEmpty();
      this.#field.focus();
      return;
    }
    const { query, caseSensitive, scope } = former.question;
    this.#field.set(query, caseSensitive);
    this.#showResults(former.first.totalHits > 0);
    if (former.first.totalHits === 0) this.#empty.hidden = false;
    this.#resume();
    if (scope !== this.#state.scope) this.#actions.chooseScope(scope);
    this.#field.focus();
  }

  #draw(found: Found): void {
    const { first, profile, answers, question } = found;
    this.#subcorpora = this.#state.subcorpora;
    this.#describe(found);
    if (first.totalHits === 0) {
      this.#showResults(false);
      this.#drawEmpty();
      return;
    }
    this.#showResults(true);
    this.#lines.show(answers, first, profile);
    this.#collocates.show(answers);
    this.#showDispersion(found);
    this.#strip.show(profile, this.#subcorpora, question.scope);
    this.#resume();
  }

  #showDispersion({ profile, question }: Found): void {
    this.#dispersion.show(question.query,
      this.#sizes && textGroups(profile, this.#sizes, this.#subcorpora, question.scope));
  }

  /** The sentence beside the query, and the strip, for the subcorpora that are known. */
  #describe(found: Found): void {
    const { first, profile, question: { scope } } = found;
    if (first.totalHits === 0) {
      this.#say("", "");
      return;
    }
    // The core gives a corpus its subcorpora in the same order as the choice of texts.
    const named = profile.groups.length === this.#subcorpora.length ? this.#subcorpora : [];
    const most = scope.ids === null ? mostOccurrences(profile, named) : "";
    this.#say(`${counted(first.totalHits, "occurrence", "occurrences")} in ${whole(first.documentsWithHits)} of ${
      texts(first.selectedDocumentsTotal)}.${most === "" ? "" : ` ${most}`}`,
    html("span", { title: DP_MEANING }, `DP ${dpPair(first.dp, first.randomDp)}`),
    scope.name === null ? "" : scope.subcorpus === null ? `, ${scope.name} selected` : `, subcorpus: ${scope.name}`);
    const drawable = profile.groups.length === Math.max(1, named.length);
    this.#strip.element.hidden = this.#strip.save.hidden = !drawable;
    if (drawable) this.#strip.show(profile, named, scope);
    if (this.#sizes) this.#showDispersion(found);
  }

  #say(sentence: string, ...small: Array<string | HTMLElement>): void {
    this.#said.textContent = sentence;
    this.#small.replaceChildren(...small);
  }

  #showResults(shown: boolean): void {
    this.#strip.element.hidden = this.#strip.save.hidden = !shown;
    this.#tabsLine.hidden = this.#stage.hidden = !shown;
    if (shown) this.#empty.hidden = true;
  }

  /** What the screen says without lines: why there are none, and four words to begin with. */
  #drawEmpty(): void {
    const question = this.#found?.question;
    const { build, scope } = this.#state;
    const sentence = question
      ? `No occurrences of “${question.query}”${scope.name === null ? "" : ` in ${scope.name}`}.`
      : "Word or phrase.";
    this.#empty.hidden = false;
    if (this.#empty.dataset.sentence === sentence && this.#empty.childElementCount > 0) return;
    this.#empty.dataset.sentence = sentence;
    this.#empty.replaceChildren(sentence);
    const request = this.#examples.next();
    askExamples(build, scope).then((words) => {
      if (!this.#examples.isCurrent(request) || words.length === 0) return;
      this.#empty.append(" Examples: ", ...words.flatMap((word, index) => [
        index === 0 ? "" : ", ", button("search-example", word, () => this.#search(word, false)),
      ]), ".");
    }, () => { /* The sentence stands without examples. */ });
  }

  #open(tab: Tab): void {
    if (tab !== this.#settings.tab) this.#closeReader();
    this.#settings.tab = tab;
    this.#actions.location?.(this.#found?.question.query ?? this.#asking?.query ?? "", tab);
    this.#resume();
  }

  /** Show the tab that is open, at its present size. */
  #resume(): void {
    const { tab } = this.#settings;
    this.#tabs.select(tab);
    this.#panel.setAttribute("aria-labelledby", `${PANEL}-tab-${tab}`);
    for (const [name, tools] of Object.entries(this.#tools)) tools.hidden = name !== tab;
    this.#lines.element.hidden = tab !== "lines";
    this.#collocates.element.hidden = tab !== "collocates";
    this.#dispersion.element.hidden = tab !== "dispersion";
    if (!this.#found || this.#found.first.totalHits === 0) return;
    this.#strip.draw();
    ({ lines: this.#lines, collocates: this.#collocates, dispersion: this.#dispersion })[tab].resume();
  }

  #openReader(reading: Reading, from: HTMLElement | SVGElement | null): void {
    if (!this.#found) return;
    if (from) this.#readFrom = from;
    this.#stage.classList.add("is-reading");
    void this.#reader.open(reading, this.#found.answers);
  }

  #closeReader(): void {
    if (!this.#reader.isOpen) return;
    const held = this.#reader.element.contains(document.activeElement);
    const from = this.#readFrom;
    this.#readFrom = null;
    this.#openings.next();
    this.#reader.close();
    this.#stage.classList.remove("is-reading");
    this.#lines.release();
    if (!held) return;
    if (from?.isConnected) from.focus({ preventScroll: true });
    else this.#lines.focus();
  }

  /** Open a text at its first occurrence. In corpus order, the lines of a text stand together. */
  async #openText(id: number, from: HTMLElement | SVGElement): Promise<void> {
    const { documentIds, documentCounts } = this.#found!.profile;
    const place = documentIds.indexOf(id);
    if (place >= 0) await this.#openLine(documentCounts.slice(0, place).reduce((sum, count) => sum + count, 0), from);
  }

  async #openLine(index: number, from: HTMLElement | SVGElement): Promise<void> {
    const { answers, first: { totalHits } } = this.#found!;
    const request = this.#openings.next();
    try {
      const { rows } = await answers.lines([], null, index, 1);
      if (!this.#openings.isCurrent(request) || !rows?.[0]) return;
      this.#openReader({
        row: rows[0], hasPrevious: index > 0, hasNext: index < totalHits - 1,
        move: (step) => void this.#openLine(index + step, from),
      }, from);
    } catch (error) {
      if (this.#openings.isCurrent(request)) this.#announcer.textContent = `${error}`;
    }
  }
}
