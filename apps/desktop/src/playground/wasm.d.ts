declare module "virtual:corpuswright-wasm" {
export default function init(): Promise<unknown>;
export class BrowserWorkspace {
  constructor(language: string);
  free(): void;
  add_bytes(path: string, bytes: Uint8Array): number;
  read_text(path: string): string;
  add_text(path: string, text: string): void;
  load_package(bytes: Uint8Array, expected_sha: string): string;
  attach_annotation(bytes: Uint8Array): string;
  attach_ngram_lemmas(bytes: Uint8Array): void;
  set_ngram_dates(comparable: boolean): void;
  command(name: string, arguments_: string, built_at: string): string;
}
}
