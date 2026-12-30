import type { ResultFile, ExportFormat } from "./types";

/** Serialisation runs separately from the analysis and is cancellable by stopping its worker. */
export function webResult(file: ResultFile, format: ExportFormat | "zip", signal: AbortSignal): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./writer-worker.ts", import.meta.url), { type: "module" });
    function finish(error: unknown, bytes?: Uint8Array) {
      worker.terminate();
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(bytes!.buffer as ArrayBuffer);
    }
    const cancel = () => finish(signal.reason);
    worker.onmessage = ({ data }) => finish(data.error ? Error(data.error) : null, data.bytes);
    worker.onerror = () => finish(Error("The export worker stopped."));
    signal.addEventListener("abort", cancel, { once: true });
    worker.postMessage({ file, format });
  });
}
