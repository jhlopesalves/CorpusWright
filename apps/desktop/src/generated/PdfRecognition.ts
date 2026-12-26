import type { PdfKind } from "./PdfKind.js";
import type { RecognitionReason } from "./RecognitionReason.js";
import type { PageRecognition } from "./PageRecognition.js";

export type PdfRecognition = { kind: PdfKind, reason: RecognitionReason | null, pages: Array<PageRecognition>, scanned_pages: number, digital_pages: number, scanned_with_text: number, sampled_letters: number, unmapped_share: number, column_pages: number, pages_with_lines: number, odd_page: number | null, };
