import type { TrialReading } from "./TrialReading.js";

export type TrialPage = { page_index: number, image_width: number, image_height: number, embedded: TrialReading | null, ocr: TrialReading | null, ocr_error: string | null, };
