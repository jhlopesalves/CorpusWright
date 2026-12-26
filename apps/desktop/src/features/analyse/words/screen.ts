/**
 * The Words screen: the types, lemmas, stems and parts of speech of the chosen texts.
 *
 * The page is made once for each build and then stays in place, hidden, while another view is open.
 * The settings of the lists last for as long as the project is open.
 */
import type { AnnotationScreenState } from "../annotation/control";
import { html } from "../corpus/markup";
import { whole } from "../corpus/format";
import { caseButton, numberField, picker, tabs, tick, type Field, type Tabs } from "../fields";
import type { Scope, Subcorpus } from "../scope/choice";
import { AnalysisStates, type AnalysisScreenState, type AnalysisStateActions } from "../states";
import { AnnotationView, type AnnotatedCorpus } from "./annotation-view";
import { ListView, type ListActions, type ListSummary } from "./list-view";
import type { Build, ListSettings, Unit } from "./lists";
import { KeynessPage, type KeynessLocation } from "../keyness/screen";

import {
  languageName,
  MATCH_MODES,
  modelNames,
  PARTS_OF_SPEECH,
  RATES,
  TYPE_CLASSES,
  UNITS,
  type RateChoice,
} from "./names";

export type WordsTab = Unit | "keyWords";
const WORDS_TABS: ReadonlyArray<readonly [WordsTab, string]> = [...UNITS, ["keyWords", "Key words"]];

export interface WordsScreenState extends AnalysisScreenState {
  /** Which build of the analysis this is. An annotation leaves it as it was. */
  run: number;
  build: Build;
  scope: Scope;
  subcorpora: readonly Subcorpus[];
  annotation: AnnotationScreenState;
  /** The languages of the texts. */
  languages: readonly string[];
}

export interface WordsScreenActions extends AnalysisStateActions {
  search(word: string, caseSensitive: boolean): void;
  /** Start the annotation, or cancel the one that is running. */
  annotate(): void;
  unitChanged?(unit: WordsTab): void;
  keynessLocation?(location: KeynessLocation, replace?: boolean): void;
}

const TYPING_MS = 220;
/** The next rows are asked for when fewer pixels than this are left to scroll. */
const AHEAD = 900;
const PANEL = "words-panel";

const PLACEHOLDERS: Record<Unit, string> = {
  types: "Filter the types", lemmas: "Filter the lemmas", stems: "Filter the stems", partsOfSpeech: "Parts of speech",
};

/** The settings that a project starts with. */
interface WordsSettings {
  unit: WordsTab;
  list: ListSettings;
  per: RateChoice;
}

const initialSettings = (): WordsSettings => ({
  unit: "types",
  list: {
    query: "", matchMode: "contains", include: "alphabetic", upos: "", minimum: 1, hideStopwords: false, caseSensitive: false,
  },
  per: "none",
});

export class WordsScreen {
  readonly #root: HTMLElement;
  readonly #actions: WordsScreenActions;
  readonly #states: AnalysisStates;
  #settings = initialSettings();
  #page: WordsPage | null = null;
  #run: number | null = null;
  #pendingKeyness: KeynessLocation | null | undefined;

  constructor(root: HTMLElement, actions: WordsScreenActions) {
    this.#root = root;
    this.#actions = actions;
    this.#states = new AnalysisStates(root, actions, () => { this.#page?.close(); this.#page = null; });
    root.addEventListener("scroll", () => {
      if (root.scrollHeight - root.scrollTop - root.clientHeight < AHEAD) this.#page?.nearEnd();
    }, { passive: true });
  }

  /** Forget the settings, for a project that opens or closes. */
  reset(): void {
    this.#page?.close(); this.#page = null;
    this.#settings = initialSettings();
    this.#run = null;
    this.#pendingKeyness = undefined;
  }

  select(unit: WordsTab): void {
    if (this.#page) this.#page.select(unit);
    else this.#settings.unit = unit;
  }

  restoreKeyness(location: KeynessLocation | null): void {
    this.#settings.list.include = location?.include ?? "alphabetic";
    this.#settings.list.hideStopwords = location?.hideStopwords ?? false;
    if (this.#page) this.#page.restoreKeyness(location);
    else this.#pendingKeyness = location;
    this.select("keyWords");
  }

  render(state: WordsScreenState): void {
    if (!this.#states.render(state)) return;
    if (state.overview!.totalTokens === 0) {
      if (this.#run !== state.run) this.#states.replace("page", html("div", { class: "corpus-unbuilt" },
        html("h1", { tabindex: -1 }, "Words"),
        html("p", { class: "corpus-lead", role: "status" }, "The analysis has no tokens.")));
      this.#run = state.run;
      return;
    }
    if (!this.#page || this.#run !== state.run) {
      this.#page?.close();
      const page = new WordsPage(this.#root, this.#settings, state, this.#actions);
      this.#states.replace("page", ...page.elements);
      this.#page = page;
      if (this.#pendingKeyness !== undefined) {
        page.restoreKeyness(this.#pendingKeyness);
        this.#pendingKeyness = undefined;
      }
      this.#run = state.run;
    }
    this.#page.render(state);
  }

  /** The screen is opened again. */
  opened(): void {
    this.#page?.retry();
  }
}

class WordsPage {
  readonly elements: HTMLElement[];
  readonly #scroller: HTMLElement;
  readonly #settings: WordsSettings;
  readonly #unitChanged?: (unit: WordsTab) => void;
  readonly #lists: Record<Unit, ListView>;
  readonly #tops = new Map<WordsTab, number>();
  readonly #field = html("input", {
    type: "text", class: "ask-query corpus-text", autocomplete: "off", spellcheck: "false", enterkeyhint: "search",
  });
  readonly #form: HTMLElement;
  readonly #case: HTMLButtonElement;
  readonly #answer = html("p", { class: "ask-answer", role: "status" });
  readonly #tabs: Tabs<WordsTab>;
  readonly #keyness: KeynessPage;
  readonly #ask: HTMLElement;
  readonly #fields: {
    mode: Field<ListSettings["matchMode"]>;
    include: Field<ListSettings["include"]>;
    upos: Field<string>;
    minimum: Field<number>;
    per: Field<RateChoice>;
    stopwords: Field<boolean>;
  };
  readonly #panel = html("div", { id: PANEL, role: "tabpanel", tabindex: -1 });
  readonly #annotation: AnnotationView;
  #state: WordsScreenState;
  #typing = 0;

  constructor(scroller: HTMLElement, settings: WordsSettings, state: WordsScreenState, actions: WordsScreenActions) {
    this.#scroller = scroller;
    this.#settings = settings;
    this.#unitChanged = actions.unitChanged;
    this.#state = state;
    this.#keyness = new KeynessPage(state.build, actions.search, actions.keynessLocation);
    const { list } = settings;
    const listActions: ListActions = {
      search: (word, caseSensitive) => actions.search(word, caseSensitive),
      openLemma: (lemma, upos) => this.#openLemmas({ query: lemma, upos, matchMode: "exact" }),
      openPartOfSpeech: (upos) => this.#openLemmas({ query: "", upos, matchMode: "contains" }),
      changed: () => this.#say(),
    };
    const listView = (unit: Unit): ListView =>
      new ListView(unit, state.build, () => this.#state.subcorpora, listActions);
    this.#lists = {
      types: listView("types"),
      lemmas: listView("lemmas"),
      stems: listView("stems"),
      partsOfSpeech: listView("partsOfSpeech"),
    };
    this.#annotation = new AnnotationView(() => actions.annotate());
    this.#case = caseButton(() => this.#change({ caseSensitive: !list.caseSensitive }));
    this.#form = html("form", { role: "search" }, html("span", { class: "ask-field" }, this.#field, this.#case));
    this.#form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.#readField();
    });
    this.#field.addEventListener("input", () => {
      window.clearTimeout(this.#typing);
      this.#typing = window.setTimeout(() => this.#readField(), TYPING_MS);
    });
    this.#tabs = tabs("Unit of the list", WORDS_TABS, PANEL, (unit) => this.#open(unit));
    this.#fields = {
      mode: picker("Match", MATCH_MODES, list.matchMode, (matchMode) => this.#change({ matchMode }), false),
      include: picker("Include", TYPE_CLASSES, list.include, (include) => this.#change({ include })),
      upos: picker("Part of speech", PARTS_OF_SPEECH, list.upos, (upos) => this.#change({ upos })),
      minimum: numberField("Minimum frequency", list.minimum, { minimum: 1 }, (minimum) => this.#change({ minimum })),
      per: picker("Rate", RATES, settings.per, (per) => {
        settings.per = per;
        this.#show();
      }),
      stopwords: tick("Hide stopwords", list.hideStopwords, (hideStopwords) => this.#change({ hideStopwords })),
    };
    const { mode, include, upos, minimum, per, stopwords } = this.#fields;
    this.#ask = html("div", { class: "ask" }, this.#form, this.#answer);
    this.elements = [
      html("h1", { class: "corpus-announcer", tabindex: -1 }, "Words"),
      this.#ask, this.#keyness.question,
      html("div", { class: "view-tabs" }, this.#tabs.element,
        html("div", { class: "view-tools" }, ...[mode, include, upos, minimum, per, stopwords].map(({ element }) => element))),
      this.#panel,
    ];
  }

  render(state: WordsScreenState): void {
    this.#state = state;
    this.#show();
  }

  retry(): void {
    if (this.#settings.unit !== "keyWords") this.#lists[this.#settings.unit].retry();
  }

  nearEnd(): void {
    if (this.#settings.unit !== "keyWords" && this.#listed) this.#lists[this.#settings.unit].nearEnd();
  }

  /** Whether the open tab can be listed, or waits for the annotation. */
  get #listed(): boolean {
    const { unit } = this.#settings;
    return unit === "types" || unit === "stems" || this.#state.annotation.kind === "ready";
  }

  #readField(): void {
    window.clearTimeout(this.#typing);
    // Where it filters nothing, the field is empty and the text written for the other lists is kept.
    if (!this.#field.disabled) this.#change({ query: this.#field.value });
  }

  #change(settings: Partial<ListSettings>): void {
    Object.assign(this.#settings.list, settings);
    this.#show();
  }

  select(unit: WordsTab): void { this.#open(unit); }

  restoreKeyness(location: KeynessLocation | null): void { this.#keyness.restore(location); }

  close(): void { this.#keyness.close(); this.#scroller.classList.remove("keyness-open"); }

  #open(unit: WordsTab): void {
    if (unit === this.#settings.unit) return;
    this.#readField();
    this.#tops.set(this.#settings.unit, this.#scroller.scrollTop);
    this.#settings.unit = unit;
    this.#unitChanged?.(unit);
    this.retry();
    this.#show();
    this.#scroller.scrollTop = this.#tops.get(unit) ?? 0;
  }

  #openLemmas(settings: Partial<ListSettings>): void {
    Object.assign(this.#settings.list, settings);
    this.#field.value = this.#settings.list.query;
    this.#tops.delete("lemmas");
    this.#open("lemmas");
    this.#tabs.element.querySelector<HTMLElement>("[aria-selected='true']")?.focus({ preventScroll: true });
  }

  /** Bring everything to the settings, and ask for the list if it is not there. */
  #show(): void {
    const { unit, list, per } = this.#settings;
    const keyness = unit === "keyWords";
    this.#ask.hidden = keyness;
    this.#keyness.question.hidden = !keyness;
    this.#scroller.classList.toggle("keyness-open", keyness);
    if (keyness) {
      this.#field.disabled = true;
      this.#tabs.select(unit);
      this.#panel.setAttribute("aria-labelledby", `${PANEL}-tab-${unit}`);
      const { mode, include, upos, minimum, per: rate, stopwords } = this.#fields;
      for (const { element } of [mode, upos, minimum, rate]) element.hidden = true;
      include.element.hidden = false; stopwords.element.hidden = false;
      include.set(list.include); stopwords.set(list.hideStopwords);
      if (this.#panel.firstChild !== this.#keyness.element) this.#panel.replaceChildren(this.#keyness.element);
      this.#keyness.open({ scope: this.#state.scope, subcorpora: this.#state.subcorpora,
        total: this.#state.overview!.documentCount, list });
      return;
    }
    this.#keyness.suspend();
    const annotated = unit === "lemmas" || unit === "partsOfSpeech";
    const { overview, annotation, languages } = this.#state;
    const corpus: AnnotatedCorpus = {
      documentCount: overview!.documentCount, totalTokens: overview!.totalTokens, languages,
    };
    const absent = this.#annotation.render(annotation, corpus) ? null : this.#annotation.element;
    const filtered = this.#listed && unit !== "partsOfSpeech";
    this.#tabs.select(unit);
    this.#panel.setAttribute("aria-labelledby", `${PANEL}-tab-${unit}`);

    this.#form.classList.toggle("is-off", !filtered);
    this.#field.disabled = !filtered;
    const query = filtered ? list.query : "";
    if (this.#field !== document.activeElement && this.#field.value !== query) this.#field.value = query;
    this.#field.placeholder = !this.#listed && unit === "lemmas" ? "Lemmas" : PLACEHOLDERS[unit];
    this.#field.setAttribute("aria-label", this.#field.placeholder);
    this.#case.hidden = !filtered || unit === "stems";
    this.#case.setAttribute("aria-pressed", String(list.caseSensitive));

    const { mode, include, upos, minimum, per: rate, stopwords } = this.#fields;
    mode.set(list.matchMode);
    include.set(list.include);
    upos.set(list.upos);
    minimum.set(list.minimum);
    rate.set(per);
    stopwords.set(list.hideStopwords);
    for (const { element } of [mode, minimum, stopwords]) element.hidden = !filtered;
    include.element.hidden = unit !== "types";
    upos.element.hidden = unit !== "lemmas" || !filtered;
    rate.element.hidden = !this.#listed;

    const wanted = !annotated || this.#listed ? this.#lists[unit].element : absent!;
    if (this.#panel.firstChild !== wanted) this.#panel.replaceChildren(wanted);
    if (this.#listed) this.#lists[unit].show(list, this.#state.scope, per);
    this.#say();
  }

  /** The sentence beside the field, about the list that is open. */
  #say(): void {
    const { unit } = this.#settings;
    if (unit === "keyWords") return;
    const [sentence, small] = this.#listed
      ? this.#sentence(unit, this.#lists[unit].summary)
      : [this.#state.annotation.kind === "unknown" ? "Loading the annotation" : "", ""];
    const written = `${sentence}\n${small}`;
    if (this.#answer.dataset.written === written) return;
    this.#answer.dataset.written = written;
    this.#answer.replaceChildren(sentence, ...(small === "" ? [] : [html("small", {}, small)]));
  }

  #sentence(unit: Unit, summary: ListSummary): [string, string] {
    if (summary.state === "waiting") return ["Loading the list", ""];
    if (summary.state === "invalid") return ["Invalid regular expression.", ""];
    if (summary.state === "failed") return [summary.message, ""];
    const { totalRows, shown, question: { settings, scope } } = summary;
    const alphabetic = settings.include === "alphabetic" || settings.include === "includeSingles";
    const [one, many] = ({
      types: alphabetic ? ["alphabetic type", "alphabetic types"] : ["type", "types"],
      lemmas: ["lemma", "lemmas"],
      stems: ["stem", "stems"],
      partsOfSpeech: ["part of speech", "parts of speech"],
    } as const)[unit];
    if (totalRows === 0) return [`No ${many} match these filters.`, ""];
    const { languages } = this.#state;
    const where = scope.name === null ? "" : ` in ${scope.name}`;
    const model = `Automatic annotation: UDPipe, ${modelNames(languages)} ${languages.length === 1 ? "model" : "models"}.`;
    const contractions = "A contraction counts once in each of its parts.";
    const small = {
      types: shown < totalRows ? `${whole(shown)} shown` : "",
      lemmas: `${model} Each lemma is counted by part of speech. ${contractions}`,
      stems: `Snowball algorithm, ${languages.map(languageName).join(", ")}.`,
      partsOfSpeech: `${model} ${contractions}`,
    }[unit];
    return [`${whole(totalRows)} ${totalRows === 1 ? one : many}${where}.`, small];
  }
}
