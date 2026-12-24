import type { TermDistributionItem } from "./TermDistributionItem.js";

export type TermTopDocuments = {
/**
 * Selected texts in which the row occurs.
 */
documentsWithTerm: number, items: Array<TermDistributionItem>, };
