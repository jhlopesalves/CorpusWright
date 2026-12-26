import type { DocumentType } from "./DocumentType.js";
import type { SourceEncoding } from "./SourceEncoding.js";
import type { DecodeStrategy } from "./DecodeStrategy.js";

export type ManifestFileRecord = { source_path: string, relative_path: string, document_type: DocumentType, output_path: string, source_size_bytes: number, original_char_count: number, applied_exclusion_ranges?: number,
/**
 * Speaker labels that stay in the text and are not counted by the application.
 */
speaker_labels_not_counted?: number, processed_char_count: number, source_hash_sha256: string, processed_hash_sha256: string, decode_policy_version: number, detected_encoding: SourceEncoding, decode_strategy: DecodeStrategy, replacement_char_count: number, warnings: Array<string>, extraction_method: string | null, page_count: number | null, };
