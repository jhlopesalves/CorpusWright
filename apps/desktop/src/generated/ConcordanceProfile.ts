import type { ConcordanceGroupProfile } from "./ConcordanceGroupProfile.js";
import type { ConcordanceNeighbour } from "./ConcordanceNeighbour.js";

export type ConcordanceProfile = { query: string, caseSensitive: boolean, totalHits: number,
/**
 * In the order of [`query_document_groups`]. A corpus without groups gives one.
 */
groups: Array<ConcordanceGroupProfile>,
/**
 * Texts with occurrences, in ascending order.
 */
documentIds: Array<number>,
/**
 * Occurrences in each text of `document_ids`.
 */
documentCounts: Array<number>,
/**
 * The 20 most frequent types immediately before the query. Equal counts follow the order of
 * the frequency list of the selected texts.
 */
left: Array<ConcordanceNeighbour>,
/**
 * The 20 most frequent types immediately after it.
 */
right: Array<ConcordanceNeighbour>, };
