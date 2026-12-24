import type { PreparationBlockKind } from "./PreparationBlockKind.js";

export type PreparationBlock = { kind: PreparationBlockKind, start: number, lines: Array<string>, was: Array<string>, };
