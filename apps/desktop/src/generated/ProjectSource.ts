import type { ProjectSourceKind } from "./ProjectSourceKind.js";
import type { ProjectSourceStatus } from "./ProjectSourceStatus.js";
import type { ProjectSourceExtractionRoute } from "./ProjectSourceExtractionRoute.js";
import type { PdfOcrQuality } from "./PdfOcrQuality.js";
import type { ProjectSourcePdfProfile } from "./ProjectSourcePdfProfile.js";
import type { FileIntakeDecision } from "./FileIntakeDecision.js";

export type ProjectSource = { id: string, path: string, file_name: string, extension: string | null, kind: ProjectSourceKind, status: ProjectSourceStatus, reason_codes: Array<string>, extraction_route: ProjectSourceExtractionRoute, pdf_profile: ProjectSourcePdfProfile | null, ocr_quality: PdfOcrQuality | null, added_at: string, last_checked_at: string | null, last_processed_at: string | null, file_intake?: FileIntakeDecision, };
