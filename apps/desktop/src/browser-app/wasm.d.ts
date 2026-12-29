declare module "virtual:corpuswright-wasm" {
  export function write_result_file(request: string, format: string): Uint8Array;
  /** A file of which the engine reads the parts that it needs. */
  export interface FileBytes {
    readonly size: number;
    read(from: number, length: number): Uint8Array;
  }
  export class BrowserAppWorkspace {
    constructor();
    free(): void;
    seed_file(path: string, bytes: Uint8Array): void;
    read_file(path: string): Uint8Array;
    remove_tree_clean(prefix: string): void;
    remove_files_left(root: string): number;
    list_files(prefix: string): string;
    usage(prefix: string): string;
    take_dirty_paths(): string;
    take_events(): string;
    begin_work(id: number, name: string, arguments_: string, built_at: string): boolean;
    begin_open_file(id: number, file: FileBytes, root: string, most_texts: number, most_bytes: number): void;
    step_work(id: number): string | undefined;
    drop_work(id: number): void;
    take_archive(id: number): Uint8Array | undefined;
    adopt_decisions(): void;
    command(name: string, arguments_: string, built_at: string): string;
  }
  export default function init(): Promise<unknown>;
}
