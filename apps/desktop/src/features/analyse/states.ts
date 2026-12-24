/**
 * The states of the analysis, the same on the Corpus, Words and Search screens: not built, building,
 * failed or cancelled, and built with settings that have since changed.
 */
import type { CleaningConfig } from "../../generated/CleaningConfig.js";
import { buildAmount } from "./corpus/format";
import { button, html } from "./corpus/markup";
import type { AnalysisBuildPhase, AnalysisBuildProgress, CorpusOverview } from "./ipc";

export interface AnalysisScreenState {
  overview: CorpusOverview | null;
  /** The settings that the analysis was built with. */
  config: CleaningConfig | null;
  stale: boolean;
  building: boolean;
  progress: AnalysisBuildProgress | null;
  /** The message of a build that failed or was cancelled. */
  notice: string | null;
}

export interface AnalysisStateActions {
  /** Start a build, or cancel the one that is running. */
  build(): void;
  openPrepare?(): void;
}

const PHASES: Record<AnalysisBuildPhase, string> = {
  loadingSources: "Loading sources",
  readingFiles: "Reading files",
  tokenising: "Tokenising",
  computingDispersion: "Computing dispersion",
  finalisingSummaries: "Finalising summaries",
};

export class AnalysisStates {
  readonly #root: HTMLElement;
  readonly #actions: AnalysisStateActions;
  readonly #left: () => void;
  readonly #stale: HTMLElement;
  readonly #content = html("div", { class: "corpus-content" });
  #building: BuildingPanel | null = null;
  #shown = "";

  /** `left` is called when what the screen showed goes away. */
  constructor(root: HTMLElement, actions: AnalysisStateActions, left: () => void) {
    this.#root = root;
    this.#actions = actions;
    this.#left = left;
    this.#stale = html("div", { class: "corpus-stale", hidden: true },
      html("p", { role: "status" }, "Settings changed since the last build."),
      button("corpus-link", "Rebuild analysis", () => actions.build()));
    root.append(this.#stale, this.#content);
  }

  /** Whether there is an analysis to show. When there is none, its state is shown instead. */
  render(state: AnalysisScreenState): boolean {
    this.#stale.hidden = !state.stale || state.building || state.overview === null;
    if (state.building) this.#showBuilding(state.progress);
    else if (state.overview === null || state.config === null) this.#showUnbuilt(state.notice);
    else return true;
    return false;
  }

  /** Put another state on the screen. The focus follows if what held it is gone. */
  replace(state: string, ...content: HTMLElement[]): void {
    const held = this.#root.contains(document.activeElement);
    this.#shown = state;
    this.#left();
    this.#content.replaceChildren(...content);
    this.#root.scrollTop = 0;
    if (held) this.#content.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  }

  #showBuilding(progress: AnalysisBuildProgress | null): void {
    if (this.#shown !== "building") {
      this.#building = new BuildingPanel(() => this.#actions.build());
      this.replace("building", this.#building.element);
    }
    this.#building!.update(progress);
  }

  #showUnbuilt(notice: string | null): void {
    const state = `unbuilt ${notice ?? ""}`;
    if (this.#shown === state) return;
    this.replace(state, html("div", { class: "corpus-unbuilt" },
      html("h1", { tabindex: -1 }, "Analysis not built"),
      notice === null ? null : html("p", { class: "corpus-notice", role: "alert" }, notice),
      this.#actions.openPrepare ? html("p", { class: "corpus-lead" },
        "The corpus profile, the frequency list and the concordance are computed from the processed text. Exclusions and cleaning rules are set in Prepare.") : null,
      html("p", { class: "corpus-actions" },
        this.#actions.openPrepare ? button("corpus-do", "Build analysis", () => this.#actions.build()) : null,
        this.#actions.openPrepare ? button("corpus-link", "Open Prepare", () => this.#actions.openPrepare?.()) : null)));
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
    this.#amount.textContent = progress ? buildAmount(progress) : "";
    if (progress && progress.filesTotal > 0) this.#bar.value = progress.filesDone / progress.filesTotal;
    else this.#bar.removeAttribute("value");
  }
}
