import type { ProjectSource } from "../../../generated/ProjectSource.js";

/** Open one text on the Prepare screen and show its processed text. */
export function openProjectSource(source: ProjectSource): void {
  window.dispatchEvent(new CustomEvent("corpuswright:prepare-open", { detail: source }));
}
