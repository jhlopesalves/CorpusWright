import type { CorpusSummary } from "../../../generated/CorpusSummary.js";

export interface ProjectCorpusLoadResult {
  summary: CorpusSummary;
  corpusVersion: number;
  recordCount: number;
}
