export type Cell = string | number | boolean | null;
export type ExportFormat = "docx" | "xlsx" | "csv";
export type RecordFields = [string, string][];
export interface ResultFile {
  name: string;
  caption: string;
  columns: string[];
  rows: Cell[][];
  record: RecordFields;
  note?: string;
  speakerLabels?: boolean;
  concordance?: boolean;
  blankNode?: boolean;
}
export interface ExportOptions {
  kind: "doc" | "data";
  format: ExportFormat;
  rows: string;
  context: number;
  seed: number;
  columns: ReadonlySet<string>;
}
export interface ExportColumn {
  key: string;
  label: string;
  checked: boolean;
  kind?: "doc" | "data";
}
export interface ExportRows {
  value: string;
  label: string;
  count: number;
}
export interface ExportSource {
  id: "words" | "lines" | "key" | "collocates" | "dispersion" | "corpus" | "parts" | "ngrams" | "ngrams-lines";
  /** A snapshot identity; changes to the question invalidate a pending export. */
  identity: string;
  variant?: string;
  title: string;
  addressable?: boolean;
  name: string;
  rows: { doc: ExportRows[]; data: ExportRows[] };
  columns: ExportColumn[];
  mandatory?: string[];
  dataHelp?: string;
  read(options: ExportOptions, signal: AbortSignal): Promise<Omit<ResultFile, "name"> & { noteDetails: string[] }>;
}
