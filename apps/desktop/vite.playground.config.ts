import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
export default defineConfig({
  base: "./",
  resolve: { alias: { "virtual:corpuswright-wasm": here("../../target/playground-engine/corpuswright_web.js") } },
  plugins: [{
    name: "playground-ipc",
    enforce: "pre",
    resolveId(source) {
      if (source === "virtual:corpuswright-wasm") return here("../../target/playground-engine/corpuswright_web.js");
      return /(?:^|\/)system-ipc(?:\.ts)?$/.test(source) ? here("./src/playground/system-ipc.ts") : null;
    }
  }, {
    name: "shared-playground-styles",
    enforce: "pre",
    transform(code,id) {
      if (id.endsWith("/src/styles.css")) return code.replace(/^@import ".*features\/(project|preparation|sources-and-preview)\.css";\s*$/gm,"");
      return null;
    }
  }],
  build: {
    // Keep all fonts as same-origin files under the strict font-source policy.
    assetsInlineLimit: 0,
    outDir: here("../../target/playground-runtime"),
    emptyOutDir: true,
    rollupOptions: {
      input: { catalogue: here("./src/playground/landing.ts"), workbench: here("./playground-workbench.html") },
      output: { entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js", assetFileNames: "assets/[name]-[hash][extname]" },
    }
  },
  worker: { format: "es" }
});
