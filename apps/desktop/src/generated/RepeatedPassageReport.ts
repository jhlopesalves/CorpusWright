import type { RepeatedPassage } from "./RepeatedPassage.js";
import type { RepeatedLine } from "./RepeatedLine.js";

export type RepeatedPassageReport = {
/**
 * Source paths in stable order; place indices refer to this list.
 */
texts: Array<string>, passages: Array<RepeatedPassage>, lines: Array<RepeatedLine>, };
