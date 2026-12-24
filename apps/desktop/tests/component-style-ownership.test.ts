import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadStyleGraph } from "../scripts/style-graph.mjs";

const desktopRoot = path.resolve("apps/desktop");
const graph = await loadStyleGraph(new URL("../src/styles.css", import.meta.url));
const moduleSource = (relativePath: string): string => {
  const absolutePath = path.join(desktopRoot, "src/styles", relativePath);
  const module = graph.modules.find(candidate => candidate.path === absolutePath);
  assert(module, `${relativePath} must be present in the style graph`);
  return module.contents;
};

const base = moduleSource("foundations/base.css");
const controls = moduleSource("components/controls.css");
const featureCss = graph.modules
  .filter(module => module.path.includes(`${path.sep}styles${path.sep}features${path.sep}`))
  .map(module => module.contents)
  .join("\n");
const ownershipCheck = readFileSync(new URL("../scripts/check-style-ownership.mjs", import.meta.url), "utf8");

for (const token of [
  "--cw-type-body-size",
  "--cw-type-help-size",
  "--cw-weight-regular",
  "--cw-weight-medium",
  "--cw-weight-semibold",
  "--cw-weight-bold",
]) {
  assert.match(base, new RegExp(`${token}:`), `base typography must define ${token}`);
}

assert.match(controls, /\.primary-btn,/);
assert.match(controls, /\.settings-input,/);
assert.doesNotMatch(featureCss, /font-weight:\s*(?:400|500|600|700)\b/);
assert.doesNotMatch(featureCss, /font-size:\s*[^;{}]*\b\d*\.?\d+(?:px|rem|em|pt|%)/);
assert.doesNotMatch(featureCss, /\bfont\s*:\s*[^;{}]*\b\d*\.?\d+(?:px|rem|em|pt|%)/);
assert.match(ownershipCheck, /featurePanelAllowList/);
assert.match(ownershipCheck, /feature selector reimplements the shared panel contract/);
assert.match(ownershipCheck, /feature control must use shared control typography/);
assert.match(ownershipCheck, /feature control must use the shared focus outline/);
assert.match(ownershipCheck, /static export typography must remain in plots\/figures\.css/);

for (const match of featureCss.matchAll(/([^{}]*(?:ready|building|build-complete|result-state)[^{}]*)\{([^{}]*)\}/gi)) {
  assert.doesNotMatch(match[2], /font-(?:family|weight|size|stretch)|letter-spacing/, `state wrapper must preserve inherited typography: ${match[1].trim()}`);
}
