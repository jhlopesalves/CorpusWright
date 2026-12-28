import { cpSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2] ?? join(ROOT, "target/site-app/CorpusWright"));

function run(command, args, cwd = ROOT) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} failed`);
}

run("cargo", ["build", "--locked", "--release", "-p", "corpuswright-web", "--features", "projects", "--target", "wasm32-unknown-unknown"]);
const engine = join(ROOT, "target/browser-app-engine");
mkdirSync(engine, { recursive: true });
const targetDir = resolve(ROOT, process.env.CARGO_TARGET_DIR ?? "target");
run("wasm-bindgen", [
  "--target",
  "web",
  "--out-dir",
  engine,
  join(targetDir, "wasm32-unknown-unknown/release/corpuswright_web.wasm"),
]);
run("npm", ["exec", "--", "vite", "build", "--config", "vite.browser-app.config.ts"], join(ROOT, "apps/desktop"));
mkdirSync(output, { recursive: true });
cpSync(join(ROOT, "docs"), output, { recursive: true });
cpSync(join(ROOT, "target/browser-app-runtime"), join(output, "app"), { recursive: true });
console.log(`Browser application staged in ${join(output, "app")}.`);
