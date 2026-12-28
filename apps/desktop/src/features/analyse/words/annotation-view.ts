/** What Lemmas and Parts of speech show while there is no annotation to list. */
import type { AnnotationScreenState } from "../annotation/control";
import { counted, texts, whole } from "../corpus/format";
import { button, html } from "../corpus/markup";
import { languageName, modelNames, MODEL_TREEBANKS } from "./names";

export interface AnnotatedCorpus {
  documentCount: number;
  totalTokens: number;
  languages: readonly string[];
}

type Absent = Exclude<AnnotationScreenState, { kind: "ready" | "running" | "unknown" | "download" | "downloadFailed" | "packagedStale" | "unavailable" }>;
type Running = Extract<AnnotationScreenState, { kind: "running" }>;

const HEADINGS: Record<Absent["kind"], string> = {
  missing: "Corpus not annotated",
  stale: "Annotation out of date",
  failed: "Annotation failed",
  cancelled: "Annotation cancelled",
  unsupported: "No annotation model",
};

export class AnnotationView {
  readonly element = html("div", { class: "words-annotation", hidden: true });
  /** Start the annotation, or cancel the one that is running. */
  readonly #act: () => void;
  #shown = "";
  #running: RunningPanel | null = null;

  constructor(act: () => void) {
    this.#act = act;
  }

  /** Whether the lists can be shown. When they cannot, the state of the annotation is. */
  render(state: AnnotationScreenState, corpus: AnnotatedCorpus): boolean {
    this.element.hidden = state.kind === "ready" || state.kind === "unknown";
    if (state.kind === "download") {
      this.#replace("download", html("p", {role:"status"}, `Download: ${(state.read/1e6).toFixed(1)} of ${(state.total/1e6).toFixed(1)} MB`),
        html("progress", {max: state.total || 1, value:state.read, "aria-label":"Download"}));
      return false;
    }
    if (state.kind === "downloadFailed") {
      this.#replace("downloadFailed", html("p", {role:"alert"}, "The corpus could not be downloaded."), button("corpus-do", "Try again", this.#act));
      return false;
    }
    if (state.kind === "packagedStale") {
      this.#replace("packagedStale", html("p", {role:"alert"}, "The downloaded annotation does not match this version of the corpus. It needs updating."));
      return false;
    }
    if (state.kind === "unavailable") {
      this.#replace("unavailable", html("p", {}, "Lemmas and parts of speech are available in the desktop application."));
      return false;
    }
    if (this.element.hidden) {
      this.#replace(state.kind);
      return state.kind === "ready";
    }
    if (state.kind === "running") {
      if (this.#shown !== "running") {
        const panel = new RunningPanel(this.#act);
        this.#replace("running", ...panel.elements);
        this.#running = panel;
      }
      this.#running!.update(state, corpus);
    } else if (state.kind !== "ready" && state.kind !== "unknown") {
      const shown = JSON.stringify([state, corpus]);
      if (this.#shown !== shown) this.#replace(shown, ...this.#absent(state, corpus));
    }
    return false;
  }

  /** Put another state in place. The focus follows if what held it is gone. */
  #replace(shown: string, ...content: HTMLElement[]): void {
    const held = this.element.contains(document.activeElement);
    this.#shown = shown;
    this.#running = null;
    this.element.replaceChildren(...content);
    if (held) this.element.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }

  #absent(state: Absent, corpus: AnnotatedCorpus): HTMLElement[] {
    const heading = html("h2", { tabindex: -1 }, HEADINGS[state.kind]);
    if (state.kind === "unsupported") {
      return [heading, html("p", { class: "corpus-lead" },
        `The annotator has no model for ${state.languages.map(languageName).join(", ")}.`)];
    }
    const lead = state.kind === "failed"
      ? html("p", { class: "corpus-notice", role: "alert" }, state.message)
      : state.kind === "stale"
        ? html("p", { class: "corpus-lead" }, "The texts have changed since they were annotated.")
        : html("p", { class: "corpus-lead" },
          "Lemmas and parts of speech come from automatic annotation, a separate step that takes longer than the analysis. The result is saved with the analysis.");
    const facts: Array<[string, string]> = [
      ["Annotator", "UDPipe"],
      ["Model", `${modelNames(corpus.languages)}, ${MODEL_TREEBANKS}`],
      ["Texts", whole(corpus.documentCount)],
      ["Tokens", whole(corpus.totalTokens)],
    ];
    return [
      heading,
      lead,
      html("dl", {}, ...facts.map(([name, value]) => html("div", {}, html("dt", {}, name), html("dd", {}, value)))),
      html("p", { class: "corpus-actions" }, button("corpus-do", "Annotate corpus", this.#act)),
    ];
  }
}

/** The progress of the annotation. It is brought up to date in place, so Cancel stays under the pointer. */
class RunningPanel {
  readonly elements: HTMLElement[];
  readonly #bar = html("progress", { max: 1, "aria-label": "Annotating" });
  readonly #amount = html("span");
  readonly #left = html("span");
  readonly #cancel: HTMLButtonElement;

  constructor(cancel: () => void) {
    this.#cancel = button("corpus-link", "Cancel", () => {
      this.#cancel.disabled = true;
      cancel();
    });
    this.elements = [
      html("h2", { tabindex: -1 }, "Annotating"),
      this.#bar,
      html("p", { class: "corpus-lead" }, this.#amount, this.#left, "The other lists and Search remain available."),
      html("p", { class: "corpus-actions" }, this.#cancel),
    ];
  }

  update(state: Running, corpus: AnnotatedCorpus): void {
    this.#cancel.disabled = state.cancelling;
    this.#amount.textContent = `${amount(state, corpus)} `;
    this.#left.textContent = state.remaining === null ? "" : `${timeLeft(state.remaining)} `;
    if (state.phase === "Annotating" && state.tokensTotal > 0) {
      this.#bar.value = state.tokensDone / state.tokensTotal;
    } else this.#bar.removeAttribute("value");
  }
}

function amount(state: Running, corpus: AnnotatedCorpus): string {
  switch (state.phase) {
    case "Annotating":
      return `${whole(state.filesDone)} of ${texts(state.filesTotal)}, ${counted(state.tokensDone, "token", "tokens")}.`;
    case "WritingCache":
    case "Completed":
      return `Saving the annotation of ${texts(corpus.documentCount)}.`;
    default:
      return "Loading the annotation model.";
  }
}

function timeLeft(milliseconds: number): string {
  const minutes = Math.ceil(milliseconds / 60_000);
  return minutes <= 1 ? "Less than a minute left." : `About ${whole(minutes)} minutes left.`;
}
