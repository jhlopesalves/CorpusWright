import init, { write_result_file } from "virtual:corpuswright-wasm";

self.onmessage = async ({ data }: MessageEvent<{ file: unknown; format: string }>) => {
  try {
    await init();
    const bytes = write_result_file(JSON.stringify(data.file), data.format);
    self.postMessage({ bytes }, { transfer: [bytes.buffer] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
