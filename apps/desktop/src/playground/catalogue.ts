/** The published catalogue, never a second source of corpus descriptions. */
import { CORPORA } from "../shared/site";
import type { Listing } from "./listing";
export interface Resource { file: string; bytes: number; sha256: string }
export interface Corpus {
  id: string;
  name: string;
  language: "en" | "pt" | "fr";
  version: string;
  status: "ready";
  description: string;
  /** Absent from a catalogue published before the list had columns. */
  list?: Listing;
  changes: string;
  source: { name: string; address: string | null };
  licence: { name: string; address: string | null };
  citation: string;
  package: Resource;
  analysis: {
    texts: number;
    tokens: number;
    types: number;
    subcorpora: Array<{ name: string; folder?: string; tokens: number; texts: number }>;
    annotation: Resource & { notice: string; uncompressedBytes: number };
    lemmas?: Resource & { uncompressedBytes: number };
    datesComparable?: boolean;
    notice: string;
    credits: string;
  };
}
export interface Credit {
  file: string; title: string; author: string; source: string; licence: string;
  link: string; credit: string; subcorpus: string;
}
export const catalogueRoot = new URL(CORPORA);
export const catalogueUrl = new URL("catalogue.json", catalogueRoot);
export function resourceUrl(file: string): URL {
  const url = new URL(file, catalogueRoot);
  if (url.origin !== catalogueRoot.origin || !url.pathname.startsWith(catalogueRoot.pathname) || url.search || url.hash) {
    throw Error("Invalid corpus address.");
  }
  return url;
}
export async function readCatalogue(): Promise<Corpus[]> {
  const response = await fetch(catalogueUrl);
  if (!response.ok) throw Error("The catalogue could not be downloaded.");
  const payload = await response.json() as { format: number; corpora: Corpus[] };
  if (payload.format !== 1 || !Array.isArray(payload.corpora)) throw Error("Invalid corpus catalogue.");
  return payload.corpora.filter(item => item.status === "ready" && item.package && item.analysis);
}
export const number = (n: number) => n.toLocaleString("en-GB");
export const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
