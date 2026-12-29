/** Decisions on their way to the project, for a host that has to keep them if the page goes away. */
import { inBrowser } from "./surface";

export const DECISION_EVENT = "corpuswright:decision";

export interface DecisionOnItsWay {
  /** The command that stores it, which may still wait for others. */
  command: string;
  rootPath: string;
  /** What the command would be given now. Most decisions are stored before anybody asks. */
  args(): Record<string, unknown>;
  /** Settled when the project has the decision, or has refused it. */
  stored: Promise<unknown>;
}

export function announceDecision(decision: DecisionOnItsWay): void {
  if (inBrowser()) window.dispatchEvent(new CustomEvent(DECISION_EVENT, { detail: decision }));
}
