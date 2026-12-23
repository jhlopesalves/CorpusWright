import type { PreparationLineRange } from "./PreparationLineRange.js";

export type PreparationTextSummary = { sourcePath: string, lines: number, before: number, after: number, spans: Array<PreparationLineRange>, };
