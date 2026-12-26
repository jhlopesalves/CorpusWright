import type { ExportSpeakerLabels } from "./ExportSpeakerLabels.js";
import type { ExportPreparationExclusions } from "./ExportPreparationExclusions.js";
import type { CleaningConfig } from "./CleaningConfig.js";
import type { ManifestFileRecord } from "./ManifestFileRecord.js";
import type { TokenizationManifest } from "./TokenizationManifest.js";

export type ExportManifest = { app_name: string, app_version: string | null, export_timestamp: string, files_exported: number, warnings_count: number, cleaning_config: CleaningConfig, preparation_exclusions?: ExportPreparationExclusions, speaker_labels_not_counted?: ExportSpeakerLabels, decode_policy_version: number, tokenization: TokenizationManifest,
/**
 * Version of the rule that makes two forms one type. Absent from older manifests.
 */
type_key_version?: number, files: Array<ManifestFileRecord>, };
