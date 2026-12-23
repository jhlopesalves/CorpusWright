import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadStyleGraph } from "../scripts/style-graph.mjs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const navigation = readFileSync(new URL("../src/app/view-navigation.ts", import.meta.url), "utf8");
const styles = (await loadStyleGraph(new URL("../src/styles.css", import.meta.url))).css;

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return styles.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
}

for (const selector of [
  ".analyse-workbench",
  ".analyse-content",
  ".analyse-status-row",
  ".analyse-tool-content",
  ".analyse-overview",
]) {
  assert.doesNotMatch(
    ruleBody(selector),
    /(?:^|;)\s*(?:font(?:-family|-weight|-style|-stretch|-synthesis|-variation-settings)?|letter-spacing|text-shadow|transform|zoom)\s*:/,
    `${selector} must not leak typography into Analyse state content`,
  );
}

assert.match(
  ruleBody(".analyse-workbench"),
  /scrollbar-gutter:\s*stable/,
  "Analyse must reserve its scrollbar gutter so state height cannot shift text onto half pixels",
);

const stableMarkup = html.slice(
  html.indexOf('<section id="analyse-workbench"'),
  html.indexOf('<section id="frequency-list-pane"'),
);
for (const witness of [
  'class="analyse-eyebrow">Analyse',
  '<h1 id="analyse-title">Analyse corpus</h1>',
  'id="analyse-build-button" class="primary-btn"',
  'id="analyse-build-note"',
]) {
  assert(stableMarkup.includes(witness), `Stable Analyse markup must retain ${witness}`);
}

assert(html.includes('<section id="corpus-view" class="corpus-view hidden" aria-label="Corpus">'), "The Corpus view must keep its name");

const views = html.slice(html.indexOf('<nav id="view-navigation"'), html.indexOf("</nav>"));
for (const [view, name] of [["prepare", "Prepare"], ["corpus", "Corpus"], ["words", "Words"], ["search", "Search"]]) {
  assert.match(views, new RegExp(`<button class="frame-view" type="button" data-view="${view}"[^>]*>${name}</button>`));
}
assert.doesNotMatch(
  navigation,
  /analysisStatus|analysisCorpus|is-ready|is-building|classList|className|fontWeight|style\.font/,
  "The views must not vary their classes or typography by analysis state",
);

const statefulSelector = /([^{}]*(?:analysis|analyse)[^{}]*(?:ready|building|cancelled|error|stale|not-built|result-state)[^{}]*)\{([^{}]*)\}/gi;
for (const match of styles.matchAll(statefulSelector)) {
  assert.doesNotMatch(
    match[2]!,
    /font(?:-family|-weight|-style|-stretch|-synthesis|-variation-settings)?\s*:/,
    `Analysis state selector must not alter inherited typography: ${match[1]!.trim()}`,
  );
}

for (const selector of [
  ".analyse-eyebrow",
  ".analyse-header h1",
  ".analyse-status-text",
  ".analyse-section h2",
]) {
  const body = ruleBody(selector);
  const weight = selector === ".analyse-header h1" ? "--type-display-font-weight" : "--cw-weight-bold";
  assert(body.includes(`font-weight: var(${weight})`), `${selector} must retain its semantic weight`);
  assert.doesNotMatch(
    body,
    /font-weight:\s*(?:[1-9]50)/,
    `${selector} must use an available face rather than a synthetic intermediate weight`,
  );
}
assert.match(styles, /--cw-weight-bold:\s*700/);

assert.match(ruleBody(".frame-bar .frame-view"), /font-weight: var\(--cw-weight-semibold\)/);
const currentView = ruleBody('.frame-bar .frame-view[aria-current="page"]');
assert.match(currentView, /box-shadow: inset 0 -3px var\(--cw-frame-current-line\)/);
assert.doesNotMatch(currentView, /font/, "The current view must keep the weight of the others so that the names do not move");
assert.match(ruleBody(".frame-bar :focus-visible"), /outline: 2px solid var\(--cw-frame-focus\)/);
