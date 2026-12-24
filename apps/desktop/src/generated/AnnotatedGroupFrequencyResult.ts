export type AnnotatedGroupFrequencyResult = {
/**
 * For each row, one count per group in the order of [`query_document_groups`]. They add up to
 * the frequency that the list shows without a document selection.
 */
counts: Array<Array<number>>, };
