export type ConcordanceGroupProfile = { occurrences: number, selectedDocuments: number,
/**
 * Selected texts in which the query occurs.
 */
documentsWithHits: number, selectedTokens: number,
/**
 * Occurrences in equal intervals of all the tokens of the group, selected or not, with its
 * texts in ascending order of their IDs.
 */
intervals: Array<number>, };
