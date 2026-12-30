/**
 * The Corpus screen: what the whole corpus contains, from its totals to its dispersion.
 *
 * The screen is made once for each build and then stays in place, hidden, while another view is
 * open. Its scroll, its open method, its tables and the point kept open are therefore still there
 * when the reader returns.
 */
import { inBrowser } from "../../../app/surface";
import { inTurns } from "../../../app/turns";
import type { CleaningConfig } from "../../../generated/CleaningConfig.js";
import type { CorpusOverview, DocumentGroup } from "../ipc";
import type { OverviewGlossaryId } from "../overview/glossary";
import { AnalysisStates, type AnalysisScreenState, type AnalysisStateActions } from "../states";
import { corpusExport } from "../../result-export/corpus";
import { BuiltCorpus, forgetBuild, type TextSize } from "./answers";
import type { FigureHost } from "./figure-view";
import { corpusSize } from "./format";
import { MapView } from "./map-view";
import { button, html } from "./markup";
import { MethodPanel } from "./method";
import { ProfileView, type PartId } from "./profile";
import { drawRecord, drawSmallFigures, drawSubcorpora, markSubcorpora } from "./summary";

export interface CorpusScreenState extends AnalysisScreenState {
  name: string;
  description: string | null;
  /** Place of the subcorpus that Words and Search describe, or null. */
  subcorpus: number | null;
  /** Whether Words and Search describe the whole corpus. */
  whole: boolean;
}

export interface CorpusScreenActions extends AnalysisStateActions {
  search(query: string): void;
  /** Show a text. False when the project no longer has it. */
  openText(sourcePath: string): Promise<boolean>;
  /** Choose a subcorpus for Words and Search, or release the chosen one. */
  chooseSubcorpus(index: number): void;
  /** Open Keyness. */
  compare?(): void;
}

const KEYS_ID = "corpus-point-keys";

export class CorpusScreen {
  readonly #root: HTMLElement;
  readonly #actions: CorpusScreenActions;
  readonly #announcer = html("p", { class: "corpus-announcer", role: "status" });
  readonly #keys = html("p", { class: "corpus-announcer", id: KEYS_ID },
    "Arrow keys move between points. Enter keeps the information of a point open and Escape closes it.");
  readonly #states: AnalysisStates;
  #page: CorpusPage | EmptyPage | null = null;

  constructor(root: HTMLElement, actions: CorpusScreenActions) {
    this.#root = root;
    this.#actions = actions;
    this.#states = new AnalysisStates(root, actions, () => {
      this.#page = null;
      this.#announcer.textContent = "";
    });
    root.append(this.#announcer, this.#keys);
    new ResizeObserver(() => this.draw()).observe(root);
    new MutationObserver(() => this.draw(true))
      .observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
    // The words are measured, so the map is drawn again when its typeface is ready.
    void document.fonts?.ready.then(() => this.draw(true));
    root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.defaultPrevented && this.#page?.escape()) event.stopPropagation();
    });
  }

  render(state: CorpusScreenState): void {
    if (this.#states.render(state)) this.#showPage(state.overview!, state.config!);
    else forgetBuild();
    this.#page?.rename(state.name, state.description);
    this.#page?.choose(state.subcorpus, state.whole);
  }

  exportSource() { return this.#page instanceof CorpusPage?this.#page.exportSource():null; }

  /** Fit the drawings to the width of the window, or draw them again whatever its width. */
  draw(again = false): void {
    if (this.#root.clientHeight === 0) return;
    this.#root.style.setProperty("--corpus-view-height", `${this.#root.clientHeight}px`);
    this.#page?.draw(again);
  }

  #showPage(overview: CorpusOverview, config: CleaningConfig): void {
    if (this.#page?.overview === overview) return;
    if (overview.totalTokens === 0) {
      const empty = new EmptyPage(overview);
      this.#states.replace("page", ...empty.elements);
      this.#page = empty;
      return;
    }
    const page = new CorpusPage(new BuiltCorpus(overview, config), {
      openWord: (word) => this.#actions.search(word),
      openText: (sourcePath) => this.#actions.openText(sourcePath),
      chooseSubcorpus: (index) => this.#actions.chooseSubcorpus(index),
      compare: this.#actions.compare?.bind(this.#actions),
      announce: (text) => { this.#announcer.textContent = text; },
      keysId: KEYS_ID,
      textScale: () => Number(getComputedStyle(this.#root).getPropertyValue("--cw-font-scale")) || 1,
    }, this.#root);
    this.#states.replace("page", ...page.elements);
    this.#page = page;
    this.draw(true);
  }
}

/** An analysis without tokens has no figures. */
class EmptyPage {
  readonly elements: HTMLElement[];
  readonly overview: CorpusOverview;
  readonly #name = html("h1", { tabindex: -1 });
  readonly #description = html("p", { class: "corpus-description" });

  constructor(overview: CorpusOverview) {
    this.overview = overview;
    this.elements = [html("div", { class: "corpus-below" },
      html("section", {}, this.#name, this.#description,
        html("p", { class: "corpus-lead", role: "status" }, "The analysis has no tokens.")),
      drawRecord(overview))];
  }

  rename(name: string, description: string | null): void {
    nameProject(this.#name, this.#description, name, description);
  }

  choose(): void {}

  draw(): void {}

  escape(): boolean {
    return false;
  }
}

function nameProject(title: HTMLElement, below: HTMLElement, name: string, description: string | null): void {
  title.textContent = name;
  below.textContent = description ?? "";
  below.hidden = !description;
}

class CorpusPage {
  readonly elements: HTMLElement[];
  readonly overview: CorpusOverview;
  readonly #scroller: HTMLElement;
  readonly #name = html("h1", { tabindex: -1 });
  readonly #description = html("p", { class: "corpus-description" });
  readonly #map: MapView;
  readonly #profile: ProfileView;
  readonly #method: MethodPanel;
  readonly #facts = html("div", { class: "corpus-facts" });
  readonly #profileLead = html("p", { class: "corpus-lead" });
  readonly #subcorpora = html("section", { class: "corpus-subcorpora", hidden: true },
    html("div", { class: "corpus-subcorpora-head" }, html("div", {}, html("h2", {}, "Subcorpora"),
      html("p", { class: "corpus-lead" }, "Text length in tokens, logarithmic scale. One dot per text."))));
  #methodOpener: HTMLElement | null = null;
  #lengths: number[] | null = null;
  #dispersions: number[] | null = null;
  #groups: DocumentGroup[] = [];
  #groupsReady = false;
  #sizes: TextSize[] | null = null;
  #subcorpus: number | null = null;
  readonly #chooseSubcorpus: (index: number) => void;

  constructor(
    corpus: BuiltCorpus,
    host: Omit<FigureHost, "openMethod"> & Pick<CorpusScreenActions, "chooseSubcorpus" | "compare">,
    scroller: HTMLElement,
  ) {
    const { overview } = corpus;
    this.#chooseSubcorpus = host.chooseSubcorpus;
    if (host.compare) this.#subcorpora.querySelector(".corpus-subcorpora-head")!
      .append(button("corpus-compare", "Compare subcorpora", host.compare));
    this.overview = overview;
    this.#scroller = scroller;
    const figureHost: FigureHost = {
      ...host,
      openMethod: (term, from) => this.#toggleMethod(term as OverviewGlossaryId, from),
    };
    this.#map = new MapView(overview.documentCount, figureHost);
    this.#profile = new ProfileView(corpus, figureHost);
    this.#method = new MethodPanel(() => this.#closeMethod());
    this.#drawFacts();
    const status = html("p", { class: "corpus-lead", role: "status" }, "Computing type statistics");
    this.elements = [
      html("div", { class: "corpus-hero" },
        html("div", { class: "corpus-hero-text" },
          this.#name, this.#description, this.#search(host.openWord),
          html("p", { class: "corpus-totals" }, corpusSize(overview))),
        this.#map.element),
      html("div", { class: "corpus-below" },
        this.#subcorpora,
        html("section", { class: "corpus-profile" },
          html("h2", {}, "Corpus profile"),
          this.#profileLead,
          this.#facts,
          status,
          html("div", { class: "corpus-profile-grid" }, this.#profile.element, this.#method.element)),
        drawRecord(overview)),
    ];
    corpus.ask({
      map: (map) => {
        this.#dispersions = map.dispersions;
        this.#map.show(map);
        this.#drawFacts();
      },
      groups: (groups) => {
        this.#groups = groups;
        this.#groupsReady = true;
        this.#subcorpora.dataset.exportGroups = "ready";
        this.#profile.receiveGroups(groups);
        this.#drawSubcorpora();
      },
      sizes: (sizes) => {
        this.#sizes = sizes;
        this.#subcorpora.dataset.exportSizes = "ready";
        this.#profile.receiveSizes(sizes);
        this.#drawSubcorpora();
      },
      lengths: (lengths) => this.#profile.receiveLengths(lengths),
      profile: (profile) => {
        status.remove();
        this.#lengths = profile.documentLengths;
        this.#profile.receiveProfile(profile);
        this.#drawFacts();
        if (this.#method.term) this.#method.show(this.#method.term, overview, this.#lengths);
      },
    }, (name, message) => {
      if (name === "map") this.#map.fail(message);
      if (name === "lengths") this.#profile.failLengths(message);
      if (name === "profile") {
        status.remove();
        this.#profile.failProfile(message);
      }
      if (name === "groups" || name === "sizes") {
        this.#subcorpora.hidden = false;
        this.#subcorpora.append(html("p", { class: "corpus-error", role: "alert" }, message));
      }
    });
  }

  rename(name: string, description: string | null): void {
    nameProject(this.#name, this.#description, name, description);
  }

  draw(again = false): void {
    const figures = [this.#map, ...this.#profile.figures];
    // In the browser the screen shows itself first, and then its figures one by one.
    if (inBrowser()) inTurns(figures.map((figure) => () => figure.draw(again)));
    else for (const figure of figures) figure.draw(again);
  }

  /** Escape closes the last thing that was opened: first a point, then the method. */
  escape(): boolean {
    if ([this.#map, ...this.#profile.figures].some((figure) => figure.release())) return true;
    if (!this.#method.term) return false;
    this.#closeMethod();
    return true;
  }

  #search(search: (query: string) => void): HTMLElement {
    const query = html("input", {
      type: "text", class: "corpus-query", placeholder: "Word or phrase", "aria-label": "Find a word or phrase",
      autocomplete: "off", spellcheck: "false", enterkeyhint: "search",
    });
    const form = html("form", { role: "search" }, query);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const wanted = query.value.trim();
      if (!wanted) return;
      query.value = "";
      search(wanted);
    });
    return form;
  }

  exportSource() { return this.#sizes&&this.#groupsReady?corpusExport(this.overview,this.#sizes,this.#groups):null; }

  #drawFacts(): void {
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".corpus-fact")?.dataset.part;
    this.#facts.replaceChildren(
      ...drawSmallFigures(this.overview, this.#lengths, this.#dispersions, (part) => this.#goTo(part)));
    if (focused) this.#facts.querySelector<HTMLElement>(`[data-part="${focused}"]`)?.focus({ preventScroll: true });
  }

  #goTo(id: PartId): void {
    const part = this.#profile.part(id);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    part.scrollIntoView({ behavior: still ? "auto" : "smooth" });
    part.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true });
  }

  #drawSubcorpora(): void {
    if (this.#groups.length < 2) return;
    this.#subcorpora.hidden = false;
    const held = document.activeElement?.closest<HTMLElement>(".corpus-groups button")?.dataset.group;
    this.#subcorpora.querySelector(".corpus-groups")?.remove();
    this.#subcorpora.append(drawSubcorpora(this.#groups, this.#sizes, this.#chooseSubcorpus));
    markSubcorpora(this.#subcorpora, this.#subcorpus);
    if (held) this.#subcorpora.querySelector<HTMLElement>(`[data-group="${held}"]`)?.focus({ preventScroll: true });
  }

  /** Mark what Words and Search describe. The figures here are of the whole corpus whatever it is. */
  choose(subcorpus: number | null, whole: boolean): void {
    this.#subcorpus = subcorpus;
    markSubcorpora(this.#subcorpora, subcorpus);
    const apart = whole ? "" : `, independent of the selected ${subcorpus === null ? "texts" : "subcorpus"}`;
    this.#profileLead.textContent =
      `Descriptive statistics for the whole corpus${apart}. Quality, balance and representativeness depend on the sampling design.`;
  }

  #toggleMethod(term: OverviewGlossaryId, from: HTMLElement): void {
    if (this.#method.term === term && this.#methodOpener === from) {
      this.#closeMethod();
      return;
    }
    this.#keepInPlace(from, () => {
      this.#methodOpener = from;
      this.#method.show(term, this.overview, this.#lengths);
      this.#markMethod();
    });
    this.#method.focus();
  }

  #closeMethod(): void {
    const from = this.#methodOpener;
    this.#methodOpener = null;
    this.#keepInPlace(from, () => {
      this.#method.hide();
      this.#markMethod();
    });
    from?.focus({ preventScroll: true });
  }

  #markMethod(): void {
    for (const control of this.#profile.element.querySelectorAll<HTMLElement>("[data-term]")) {
      control.setAttribute("aria-expanded", String(control === this.#methodOpener));
    }
  }

  /** Opening the panel narrows the figures. What the reader was looking at stays where it was. */
  #keepInPlace(element: HTMLElement | null, change: () => void): void {
    const anchor = element?.closest(".corpus-figure, .corpus-part") ?? null;
    const before = anchor?.getBoundingClientRect().top ?? 0;
    change();
    this.#profile.draw();
    if (anchor) this.#scroller.scrollTop += anchor.getBoundingClientRect().top - before;
  }
}
