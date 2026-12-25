import type { NgramsQueryForms } from "./NgramsQueryForms.js";

export type NgramsFormsResult = { offset: number, limit: number, queries: Array<NgramsQueryForms>, };
