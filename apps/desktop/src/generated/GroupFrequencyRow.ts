export type GroupFrequencyRow = { token: string,
/**
 * One count per group, in the order of [`query_document_groups`]. They add up to the
 * frequency that the list shows without a document selection.
 */
counts: Array<number>, };
