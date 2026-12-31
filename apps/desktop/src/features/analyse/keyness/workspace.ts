/** The Keyness screen: one question about two groups of texts, answered with words and with parts of speech. */
import { html } from "../corpus/markup";
import { picker, tabs, tick, type Field, type Tabs } from "../fields";
import type { Scope, Subcorpus } from "../scope/choice";
import type { AnnotationScreenState } from "../annotation/control";
import { AnalysisStates, type AnalysisScreenState, type AnalysisStateActions } from "../states";
import type { Build, ListSettings } from "../words/lists";
import { TYPE_CLASSES } from "../words/names";
import { AnnotationView } from "../words/annotation-view";
import { PartsPage } from "./parts-page";
import { KeynessPage, type KeynessLocation } from "./screen";

export type KeynessTab = "words" | "parts";
export interface KeynessScreenState extends AnalysisScreenState { run: number; build: Build; scope: Scope; subcorpora: readonly Subcorpus[]; annotation: AnnotationScreenState; languages: readonly string[] }
export interface KeynessScreenActions extends AnalysisStateActions {
  search(word: string, caseSensitive: boolean): void;
  /** Start the annotation, or cancel the one that is running. */
  annotate(): void;
  location?(tab: KeynessTab, location: KeynessLocation | undefined, replace?: boolean): void;
}
const PANEL = "keyness-panel";

export class KeynessScreen {
  readonly #actions: KeynessScreenActions; readonly #states: AnalysisStates;
  #page: Page | null = null; #run: number | null = null; #tab: KeynessTab = "words"; #pending: KeynessLocation | null | undefined;
  #list = { include: "alphabetic", hideStopwords: false } as ListSettings;
  constructor(root: HTMLElement, actions: KeynessScreenActions) {
    this.#actions = actions;
    this.#states = new AnalysisStates(root, actions, () => { this.#page?.close(); this.#page = null; });
  }
  reset(): void { this.#page?.close(); this.#page = null; this.#run = null; this.#tab = "words"; this.#pending = undefined; this.#list = { include: "alphabetic", hideStopwords: false } as ListSettings; }
  restore(tab: KeynessTab, location: KeynessLocation | null): void {
    this.#tab = tab; this.#list.include = location?.include ?? "alphabetic"; this.#list.hideStopwords = location?.hideStopwords ?? false;
    if (this.#page) this.#page.restore(tab, location); else this.#pending = location;
  }
  render(state: KeynessScreenState): void {
    if (!this.#states.render(state)) return;
    if (!this.#page || this.#run !== state.run) {
      this.#page?.close();
      const page = new Page(this.#list, state, this.#actions, this.#tab, (tab) => { this.#tab = tab; });
      // Replacing the content closes the page that was there.
      this.#states.replace("page", ...page.elements); this.#page = page; this.#run = state.run;
      if (this.#pending !== undefined) { page.restore(this.#tab, this.#pending); this.#pending = undefined; }
    }
    this.#page.render(state);
  }
  exportSource() { return this.#page?.exportSource()??null; }
  suspend(): void { this.#page?.suspend(); }
}

class Page {
  readonly elements: HTMLElement[];
  readonly #words: KeynessPage; readonly #parts: PartsPage; readonly #annotation: AnnotationView;
  readonly #tabs: Tabs<KeynessTab>; readonly #include: Field<ListSettings["include"]>; readonly #stopwords: Field<boolean>;
  readonly #panel = html("div", { id: PANEL, role: "tabpanel", tabindex: -1 });
  #tab: KeynessTab; #state: KeynessScreenState; #location: KeynessLocation | undefined; #wanted: string | null = null;
  readonly #list: ListSettings; readonly #actions: KeynessScreenActions; readonly #kept: (tab: KeynessTab) => void;
  constructor(list: ListSettings, state: KeynessScreenState, actions: KeynessScreenActions, tab: KeynessTab, kept: (tab: KeynessTab) => void) {
    this.#list = list; this.#state = state; this.#actions = actions; this.#tab = tab; this.#kept = kept;
    this.#words = new KeynessPage(state.build, actions.search, (place, replace) => {
      const { include: _, hideStopwords: __, ...location } = place;
      if (this.#tab === "words" && this.#list.include !== "alphabetic") Object.assign(location, { include: this.#list.include });
      if (this.#tab === "words" && this.#list.hideStopwords) Object.assign(location, { hideStopwords: true });
      this.#location = location;
      const part = this.#wanted ?? this.#parts?.chosen;
      actions.location?.(this.#tab, this.#tab === "parts" && part ? { ...location, part } : location, replace); }, () => this.#answered());
    this.#annotation = new AnnotationView(() => actions.annotate());
    this.#parts = new PartsPage(state.build, (word) => { 
      if (!this.#words.choose(word)) { actions.search(word, false); return; }
      // The same words stay compared, so that the chosen one is among them.
      if (this.#list.include === "alphabetic") this.#list.include = "includeSingles";
      this.#list.hideStopwords = false; this.#open("words");
    }, (word) => this.#words.isKey(word), () => this.#moved());
    this.#tabs = tabs("Unit compared", [["words", "Key words"], ["parts", "Key parts of speech"]] as const, PANEL, (next) => this.#open(next));
    this.#include = picker("Include", TYPE_CLASSES, list.include, (include) => { list.include = include; this.#show(); });
    this.#stopwords = tick("Hide stopwords", list.hideStopwords, (hide) => { list.hideStopwords = hide; this.#show(); });
    this.elements = [html("h1", { class: "corpus-announcer", tabindex: -1 }, "Keyness"), this.#words.question,
      html("div", { class: "view-tabs" }, this.#tabs.element, html("div", { class: "view-tools" }, this.#include.element, this.#stopwords.element)), this.#panel];
  }
  render(state: KeynessScreenState): void { this.#state = state; this.#show(); }
  restore(tab: KeynessTab, location: KeynessLocation | null): void { this.#tab = tab; this.#wanted = location?.part ?? null; this.#words.restore(location); }
  exportSource() { return this.#tab==="words"?this.#words.exportSource():this.#state.annotation.kind==="ready"?this.#parts.exportSource():null; }
  suspend(): void { this.#words.suspend(); }
  close(): void { this.#words.close(); }
  /** The chosen part of speech is a part of the address. */
  #moved(): void { if (this.#tab === "parts" && this.#location) this.#actions.location?.("parts", { ...this.#location, ...(this.#parts.chosen ? { part: this.#parts.chosen } : {}) }, true); }
  #open(tab: KeynessTab): void {
    if (tab === this.#tab) return;
    this.#tab = tab; this.#kept(tab); this.#show(); this.#actions.location?.(tab, this.#location);
  }
  #answered(): void { if (this.#tab === "parts" && this.#state.annotation.kind === "ready") { this.#parts.show(this.#words.comparison()); this.#parts.marked(); } }
  #show(): void {
    const { scope, subcorpora, overview } = this.#state, words = this.#tab === "words";
    this.#tabs.select(this.#tab); this.#words.question.classList.toggle("is-parts", !words); this.#panel.setAttribute("aria-labelledby", `${PANEL}-tab-${this.#tab}`);
    this.#include.set(this.#list.include); this.#stopwords.set(this.#list.hideStopwords);
    this.#include.element.hidden = this.#stopwords.element.hidden = !words;
    const corpus = { documentCount: overview!.documentCount, totalTokens: overview!.totalTokens, languages: this.#state.languages };
    const listed = words || this.#annotation.render(this.#state.annotation, corpus);
    const wanted = words ? this.#words.element : listed ? this.#parts.element : this.#annotation.element;
    if (this.#panel.firstChild !== wanted) this.#panel.replaceChildren(wanted);
    // The words of a part of speech include single letters: *I* is a pronoun.
    const list = words ? this.#list : { ...this.#list, include: "includeSingles" as const, hideStopwords: false };
    this.#words.open({ scope, subcorpora, total: overview!.documentCount, tokens: overview!.totalTokens, list });
    if (!words && listed) { this.#parts.show(this.#words.comparison(), this.#wanted); this.#wanted = null; }
  }
}
