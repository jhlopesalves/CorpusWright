/** The choice of texts of the open project, and the texts and subcorpora that it is made from. */
import { dom } from "../../../app/dom";
import { GenerationCounter } from "../../../app/generation";
import { state } from "../../../app/state";
import { readTexts, type TextSize } from "../corpus/answers";
import { queryDocumentGroups } from "../ipc";
import { TextChoice } from "../scope/choice";
import { ScopeControl } from "../scope/control";
import { askAnalysis } from "./build";

export const textChoice = new TextChoice();

const builds = new GenerationCounter<"text-choice">();
let allTexts: Promise<readonly TextSize[]> | null = null;

/** The texts of the build, in the order of their numbers. */
export function analysedTexts(): Promise<readonly TextSize[]> {
  const { analysisCorpus: overview, analysisConfig: config } = state;
  if (!overview || !config) return Promise.reject(new Error("The analysis is not built."));
  if (!allTexts) {
    const asked = askAnalysis(() => readTexts(overview.documentCount, config));
    asked.catch(() => { if (allTexts === asked) allTexts = null; });
    allTexts = asked;
  }
  return allTexts;
}

/** Forget the choice when the analysis goes, and ask for the subcorpora when there is a new one. */
export async function resetTextChoice(): Promise<void> {
  const build = builds.next();
  allTexts = null;
  textChoice.reset();
  const { analysisCorpus: overview, analysisConfig: config } = state;
  if (!overview || !config) return;
  // The button of the choice comes with the analysis. If it came with the subcorpora, a moment later,
  // it would move the views beside it from under the pointer.
  textChoice.receive([], overview.documentCount);
  // Without its subcorpora the corpus can still be described whole, or text by text.
  const groups = await askAnalysis(() => queryDocumentGroups(config)).catch(() => []);
  if (builds.isCurrent(build)) textChoice.receive(groups, overview.documentCount);
}

/** `compare` opens the comparison of subcorpora. */
export function initTextChoice(compare: () => void): void {
  new ScopeControl(
    { anchor: dom.scopeAnchor, button: dom.scopeButton, menu: dom.scopeMenu },
    textChoice,
    analysedTexts,
    (message) => { dom.statusBar.textContent = message; },
    compare,
  );
}
