/**
 * The Corpus screen: what the whole corpus contains, from its totals to its dispersion.
 *
 * The screen is made once for each build and then stays in place, hidden, while another view is
 * open. Its scroll, its open method, its tables and the point kept open are therefore still there
 * when the reader returns.
 */
import type { CleaningConfig } from "../../../generated/CleaningConfig.js";
import type { AnalysisBuildPhase, AnalysisBuildProgress, CorpusOverview } from "../ipc";
import type { OverviewGlossaryId } from "../overview/glossary";
import { BuiltCorpus, forgetBuild, type TextSize } from "./answers";
import type { DocumentGroup } from "../ipc";
import type { FigureHost } from "./figure-view";
import { counted, texts, whole } from "./format";
import { MapView } from "./map-view";
import { button, html } from "./markup";
import { MethodPanel } from "./method";
import { ProfileView, type PartId } from "./profile";
import { drawRecord, drawSmallFigures, drawSubcorpora } from "./summary";

export interface CorpusScreenState {
  name: string;
  description: string | null;
  overview: CorpusOverview | null;
  /** The settings that the analysis was built with. */
  config: CleaningConfig | null;
  stale: boolean;
  building: boolean;
  progress: AnalysisBuildProgress | null;
  /** The message of a build that failed or was cancelled. */
  notice: string | null;
}

export interface CorpusScreenActions {
  /** Start a build, or cancel the one that is running. */
  build(): void;
  openPrepare(): void;
  search(query: string): void;
  /** Show a text. False when the project no longer has it. */
  openText(sourcePath: string): Promise<boolean>;
}

const KEYS_ID = "corpus-point-keys";

const PHASES: Record<AnalysisBuildPhase, string> = {
  loadingSources: "Loading sources",
  readingFiles: "Reading files",
  tokenising: "Tokenising",
  computingDispersion: "Computing dispersion",
  finalisingSummaries: "Finalising summaries",
};

export class CorpusScreen {
  readonly #root: HTMLElement;
  readonly #actions: CorpusScreenActions;
  readonly #announcer = html("p", { class: "corpus-announcer", role: "status" });
  readonly #keys = html("p", { class: "corpus-announcer", id: KEYS_ID },
    "Arrow keys move between points. Enter keeps the information of a point open and Escape closes it.");
  readonly #stale: HTMLElement;
  readonly #content = html("div", { class: "corpus-content" });
  #page: CorpusPage | EmptyPage | null = null;
  #building: BuildingPanel | null = null;
  #shown = "";

  constructor(root: HTMLElement, actions: CorpusScreenActions) {
    this.#root = root;
    this.#actions = actions;
    this.#stale = html("div", { class: "corpus-stale", hidden: true },
      html("p", { role: "status" }, "Settings changed since the last build."),
      button("corpus-link", "Rebuild analysis", () => actions.build()));
    root.append(this.#stale, this.#content, this.#announcer, this.#keys);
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
    this.#stale.hidden = !state.stale || state.building || state.overview === null;
    if (state.building) this.#showBuilding(state.progress);
    else if (state.overview === null || state.config === null) this.#showUnbuilt(state.notice);
    else this.#showPage(state.overview, state.config);
    this.#page?.rename(state.name, state.description);
  }

  /** Fit the drawings to the width of the window, or draw them again whatever its width. */
  draw(again = false): void {
    if (this.#root.clientHeight === 0) return;
    this.#root.style.setProperty("--corpus-view-height", `${this.#root.clientHeight}px`);
    this.#page?.draw(again);
  }

  #showBuilding(progress: AnalysisBuildProgress | null): void {
    if (this.#shown !== "building") {
      forgetBuild();
      this.#building = new BuildingPanel(() => this.#actions.build());
      this.#replace("building", this.#building.element);
    }
    this.#building!.update(progress);
  }

  #showUnbuilt(notice: string | null): void {
    const state = `unbuilt ${notice ?? ""}`;
    if (this.#shown === state) return;
    forgetBuild();
    this.#replace(state, html("div", { class: "corpus-unbuilt" },
      html("h1", { tabindex: -1 }, "Analysis not built"),
      notice === null ? null : html("p", { class: "corpus-notice", role: "alert" }, notice),
      html("p", { class: "corpus-lead" },
        "The corpus profile, the frequency list and the concordance are computed from the processed text. Exclusions and cleaning rules are set in Prepare."),
      html("p", { class: "corpus-actions" },
        button("corpus-do", "Build analysis", () => this.#actions.build()),
        button("corpus-link", "Open Prepare", () => this.#actions.openPrepare()))));
  }

  #showPage(overview: CorpusOverview, config: CleaningConfig): void {
    if (this.#page?.overview === overview && this.#shown === "page") return;
    if (overview.totalTokens === 0) {
      const empty = new EmptyPage(overview);
      this.#replace("page", ...empty.elements);
      this.#page = empty;
      return;
    }
    const page = new CorpusPage(new BuiltCorpus(overview, config), {
      openWord: (word) => this.#actions.search(word),
      openText: (sourcePath) => this.#actions.openText(sourcePath),
      announce: (text) => { this.#announcer.textContent = text; },
      keysId: KEYS_ID,
      textScale: () => Number(getComputedStyle(this.#root).getPropertyValue("--cw-font-scale")) || 1,
    }, this.#root);
    this.#replace("page", ...page.elements);
    this.#page = page;
    this.draw(true);
  }

  /** Put another state on the screen. The focus follows if what held it is gone. */
  #replace(state: string, ...content: HTMLElement[]): void {
    const held = this.#root.contains(document.activeElement);
    this.#page = null;
    this.#shown = state;
    this.#announcer.textContent = "";
    this.#content.replaceChildren(...content);
    this.#root.scrollTop = 0;
    if (held) this.#content.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  }
}

class BuildingPanel {
  readonly element: HTMLElement;
  readonly #phase = html("p", { role: "status" });
  readonly #amount = html("p", { class: "corpus-lead" });
  readonly #bar = html("progress", { max: 1, "aria-label": "Building the analysis" });

  constructor(cancel: () => void) {
    const stop = button("corpus-link", "Cancel", () => {
      stop.disabled = true;
      cancel();
    });
    this.element = html("div", { class: "corpus-unbuilt" },
      html("h1", { tabindex: -1 }, "Building the analysis"),
      this.#phase, this.#bar, this.#amount,
      html("p", { class: "corpus-actions" }, stop));
  }

  update(progress: AnalysisBuildProgress | null): void {
    const phase = progress ? PHASES[progress.currentPhase] : PHASES.loadingSources;
    // The same words written again would be announced again.
    if (this.#phase.textContent !== phase) this.#phase.textContent = phase;
    this.#amount.textContent = progress
      ? `${whole(progress.filesDone)} of ${whole(progress.filesTotal)} files, ${whole(progress.tokensSeen)} tokens`
      : "";
    if (progress && progress.filesTotal > 0) this.#bar.value = progress.filesDone / progress.filesTotal;
    else this.#bar.removeAttribute("value");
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
  readonly #subcorpora = html("section", { class: "corpus-subcorpora", hidden: true },
    html("h2", {}, "Subcorpora"),
    html("p", { class: "corpus-lead" }, "Text length in tokens, logarithmic scale. One dot per text."));
  #methodOpener: HTMLElement | null = null;
  #lengths: number[] | null = null;
  #dispersions: number[] | null = null;
  #groups: DocumentGroup[] = [];
  #sizes: TextSize[] | null = null;

  constructor(corpus: BuiltCorpus, host: Omit<FigureHost, "openMethod">, scroller: HTMLElement) {
    const { overview } = corpus;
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
          html("p", { class: "corpus-totals" },
            [
              texts(overview.documentCount),
              counted(overview.totalTokens, "token", "tokens"),
              counted(overview.totalTypes, "type", "types"),
            ].join(", "))),
        this.#map.element),
      html("div", { class: "corpus-below" },
        this.#subcorpora,
        html("section", { class: "corpus-profile" },
          html("h2", {}, "Corpus profile"),
          html("p", { class: "corpus-lead" },
            "Descriptive statistics for the whole corpus. Quality, balance and representativeness depend on the sampling design."),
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
        this.#profile.receiveGroups(groups);
        this.#drawSubcorpora();
      },
      sizes: (sizes) => {
        this.#sizes = sizes;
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
    this.#map.draw(again);
    this.#profile.draw(again);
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
    this.#subcorpora.querySelector(".corpus-groups")?.remove();
    this.#subcorpora.append(drawSubcorpora(this.#groups, this.#sizes));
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
