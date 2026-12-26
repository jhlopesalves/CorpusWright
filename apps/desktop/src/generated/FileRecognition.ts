import type { PdfRecognition } from "./PdfRecognition.js";
import type { PdfKind } from "./PdfKind.js";

export type FileRecognition = { rule_version: number, digest: string, measured: PdfRecognition, moved_to: PdfKind | null, };
