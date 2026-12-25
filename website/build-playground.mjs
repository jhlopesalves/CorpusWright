import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { addressWithVersion } from "./build.mjs";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2] ?? join(ROOT,"target/site-playground"));
function run(command, args, cwd=ROOT) {
  const result = spawnSync(command, args, {cwd,stdio:"inherit"});
  if (result.status !== 0) throw Error(`${command} failed`);
}
run("cargo",["build","--locked","--release","-p","corpuswright-web","--target","wasm32-unknown-unknown"]);
const engine = join(ROOT,"target/playground-engine");
mkdirSync(engine,{recursive:true});
run("wasm-bindgen",["--target","web","--out-dir",engine,join(resolve(ROOT, process.env.CARGO_TARGET_DIR ?? "target"),"wasm32-unknown-unknown/release/corpuswright_web.wasm")]);
run("npm",["exec","--","vite","build","--config","vite.playground.config.ts"],join(ROOT,"apps/desktop"));
mkdirSync(output,{recursive:true});
cpSync(join(ROOT,"docs"),output,{recursive:true});
cpSync(join(ROOT,"target/playground-runtime"),join(output,"playground/runtime"),{recursive:true});
// The site build commits only the landing HTML; the compiled WebAssembly and Vite output are staged here.
const landing = join(output,"playground/index.html");
const html=readFileSync(landing,"utf8");
if(!html.includes("<!-- playground-runtime -->")) throw Error("Playground entry missing");
// One mark for the scripts of the Playground, so that a browser never joins files of two versions.
const runtime = (name) => join(output,"playground/runtime",name);
const contents = Buffer.concat(["catalogue.js","workbench.js","playground-workbench.html"].map(name => readFileSync(runtime(name))));
const workbench = readFileSync(runtime("playground-workbench.html"),"utf8");
if(!workbench.includes('src="./workbench.js"')) throw Error("Workbench entry missing");
writeFileSync(runtime("playground-workbench.html"),workbench.replace('src="./workbench.js"',`src="${addressWithVersion("./workbench.js",contents)}"`));
writeFileSync(landing,html.replace("<!-- playground-runtime -->", `<script type="module" src="${addressWithVersion("runtime/catalogue.js",contents)}"></script>`));
for (const path of ["catalogue.js","playground-workbench.html"]) readFileSync(join(output,"playground/runtime",path));
console.log("Website and browser runtime staged.");
