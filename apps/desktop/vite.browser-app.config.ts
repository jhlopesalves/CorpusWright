import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

function browserAppHtmlPolicy(html: string): string {
  const inlineScript = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!inlineScript) {
    throw new Error("Expected pre-paint theme script in apps/desktop/index.html.");
  }
  const digest = createHash("sha256").update(inlineScript[1], "utf8").digest("base64");
  const csp = [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval' 'sha256-${digest}'`,
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self'",
    "worker-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

  return html
    .replace('<html lang="en">', '<html lang="en-GB" data-surface="browser-app">')
    .replace(
      '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      `<meta name="viewport" content="width=device-width, initial-scale=1.0" />\n  <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
    )
    .replace('href="/favicon.png"', 'href="./favicon.png"')
    .replace('src="/mark-small-dark.svg"', 'src="./mark-small-dark.svg"');
}

export default defineConfig({
  base: "./",
  resolve: {
    alias: {
      "virtual:corpuswright-wasm": here("../../target/browser-app-engine/corpuswright_web.js"),
    },
  },
  plugins: [
    {
      name: "browser-app-ipc",
      enforce: "pre",
      resolveId(source) {
        if (source === "virtual:corpuswright-wasm") {
          return here("../../target/browser-app-engine/corpuswright_web.js");
        }
        return /(?:^|\/)system-ipc(?:\.ts)?$/.test(source)
          ? here("./src/browser-app/system-ipc.ts")
          : null;
      },
    },
    {
      name: "browser-app-html",
      transformIndexHtml: browserAppHtmlPolicy,
    },
  ],
  build: {
    assetsInlineLimit: 0,
    outDir: here("../../target/browser-app-runtime"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        app: here("./index.html"),
      },
    },
  },
  worker: { format: "es" },
});
