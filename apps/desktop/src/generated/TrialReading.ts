import type { TrialWord } from "./TrialWord.js";
import type { PdfPageExtractionMethod } from "./PdfPageExtractionMethod.js";

export type TrialReading = { method: PdfPageExtractionMethod, text: string, words: Array<TrialWord>, mean_confidence: number | null, marked_count: number, };
