import type { TermForm } from "./TermForm.js";

export type TermForms = {
/**
 * All the forms, of which `items` holds the first.
 */
totalForms: number,
/**
 * Frequency of all the forms, which is that of the row.
 */
frequency: number, items: Array<TermForm>, };
