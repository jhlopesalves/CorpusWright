import { parseCompleteThemes } from "../scripts/css-contracts.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadStyleGraph } from "../scripts/style-graph.mjs";

const styles = (await loadStyleGraph(new URL("../src/styles.css", import.meta.url))).css;
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const frequency = readFileSync(
  new URL("../src/features/analyse/workbench/frequency.ts", import.meta.url),
  "utf8",
);
const concordance = readFileSync(new URL("../src/features/analyse/concordance/model.ts", import.meta.url), "utf8");
const lines = readFileSync(
  new URL("../src/features/analyse/workbench/concordance/lines.ts", import.meta.url),
  "utf8",
);
const collocations = readFileSync(
  new URL("../src/features/analyse/workbench/concordance/collocations.ts", import.meta.url),
  "utf8",
);
const distribution = readFileSync(
  new URL("../src/features/analyse/workbench/concordance/distribution.ts", import.meta.url),
  "utf8",
);
const concordanceState = readFileSync(
  new URL("../src/features/analyse/workbench/concordance/state.ts", import.meta.url),
  "utf8",
);
const concordanceShared = readFileSync(
  new URL("../src/features/analyse/workbench/concordance/shared.ts", import.meta.url),
  "utf8",
);

const resultTableTokens = [
  "--cw-result-table-surface",
  "--cw-result-table-header-surface",
  "--cw-result-table-row-surface",
  "--cw-result-table-row-alt-surface",
  "--cw-result-table-border",
  "--cw-result-table-separator",
  "--cw-result-table-hover-surface",
  "--cw-result-table-active-surface",
  "--cw-result-table-header-text",
  "--cw-result-table-body-text",
  "--cw-result-table-muted-text",
  "--cw-result-table-track",
  "--cw-result-table-bar",
] as const;
const expectedThemes = ["wright-light", "wright-dark", "high-contrast-light", "high-contrast-dark"];
const themeSource = readFileSync(new URL("../src/styles/foundations/themes.css", import.meta.url), "utf8");
const themeBlocks = new Map(parseCompleteThemes(themeSource).map(({ id, body }) => [id, body]));

for (const theme of expectedThemes) {
  const body = themeBlocks.get(theme);
  assert(body, `${theme} must have a standalone theme block`);
  for (const token of resultTableTokens) {
    assert.match(body, new RegExp(`(?:^|\\n)\\s*${token}:`), `${theme} must define ${token}`);
  }
}

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return styles.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
}

const tableRule = ruleBody(".cw-result-table");
assert.match(tableRule, /font-family:\s*var\(--cw-font-ui\)/);
assert.match(ruleBody("html"), /font-synthesis:\s*none/);
assert.doesNotMatch(tableRule, /font-synthesis:/, "result tables inherit the application-wide synthesis policy");

const numericRule = ruleBody(".cw-result-table-numeric");
assert.match(numericRule, /font-variant-numeric:\s*tabular-nums/);
assert.match(numericRule, /font-weight:\s*var\(--cw-weight-regular\)/);

const noteRule = ruleBody(".cw-result-table-pagination-status");
assert.match(noteRule, /color:\s*var\(--cw-result-table-muted-text\)/);
assert.match(noteRule, /font-weight:\s*var\(--cw-weight-regular\)/);
assert.match(noteRule, /font-family:\s*var\(--cw-font-ui\)/);

const statefulAncestorRule = /([^{}]*(?:analysis|analyse)[^{}]*(?:ready|building|build-complete|result-state)[^{}]*)\{([^{}]*)\}/gi;
for (const match of styles.matchAll(statefulAncestorRule)) {
  assert.doesNotMatch(
    match[2]!,
    /font-(?:family|weight|style|stretch|synthesis)\s*:/,
    `Analysis state selector must not change inherited typography: ${match[1]!.trim()}`,
  );
}

assert.match(
  html,
  /class="frequency-table-wrap cw-result-table-wrap">\s*<table class="frequency-table cw-result-table">/,
  "Frequency List must consume the shared table shell",
);
assert.match(styles, /--cw-weight-regular:\s*400/);
assert.match(
  html,
  /id="frequency-page-status" class="cw-result-table-pagination-status"/,
  "Frequency pagination status must use shared muted typography",
);
assert(frequency.includes("frequency-token-cell frequency-col-term cw-result-table-lexical"));
assert(frequency.includes("numeric cw-result-table-numeric"));
assert(frequency.includes('track.setAttribute("aria-label", accessibilityLabel)'));
assert(frequency.includes("DP ${formatFixedNumber(dispersion, 2)} on a scale from 0 to 1"));
assert(!frequency.includes("fill.dataset.level"), "DP magnitude must not imply undocumented categories");

const frequencyTokenRule = ruleBody(".frequency-token-cell");
assert.equal(frequencyTokenRule, "", "Frequency lexical cells must inherit the shared lexical treatment");
assert.match(ruleBody(".cw-result-table-lexical"), /font-weight:\s*var\(--cw-weight-semibold\)/);

const frequencyNumericRule = ruleBody(".frequency-table td.numeric");
assert.doesNotMatch(frequencyNumericRule, /font-(?:family|weight|variant)/);

const dpTrackRule = ruleBody(".frequency-distribution-track");
assert.match(dpTrackRule, /height:\s*6px/);
assert.match(dpTrackRule, /background:\s*var\(--cw-result-table-track\)/);
assert(!styles.includes('.frequency-dp-fill[data-level='));

for (const [featureClass, sharedClass] of [
  ["concordance-table-wrap", "cw-result-table-wrap"],
  ["concordance-table", "cw-result-table"],
  ["concordance-collocations-table-wrap", "cw-result-table-wrap"],
  ["concordance-collocations-table", "cw-result-table"],
]) {
  assert.match(html, new RegExp(`class="[^"]*\\b${featureClass}\\b[^"]*\\b${sharedClass}\\b[^"]*"`));
}
assert(distribution.includes('tableWrap.className = "concordance-distribution-table-wrap cw-result-table-wrap"'));
assert(distribution.includes('table.className = "concordance-distribution-table cw-result-table cw-result-table--compact"'));

const headerRule = ruleBody(".cw-result-table th");
assert.match(headerRule, /font-family:\s*var\(--cw-font-ui\)/);
assert.match(headerRule, /font-weight:\s*var\(--cw-weight-medium\)/);
assert.match(headerRule, /background:\s*var\(--cw-result-table-header-surface\)/);

const lexicalRoleUses = [frequency, lines, collocations, distribution]
  .flatMap((source) => source.match(/cw-result-table-lexical/g) ?? []);
assert.equal(lexicalRoleUses.length, 2, "Only Frequency token and Collocate should use the lexical role");
assert(collocations.includes("concordance-collocate-text cw-result-table-lexical"));

for (const numericWitness of [
  "numeric cw-result-table-numeric",
  "numeric cw-result-table-numeric concordance-collocation-score",
]) {
  assert(collocations.includes(numericWitness), `Collocates must use regular numeric role: ${numericWitness}`);
}
for (const numericWitness of [
  "numeric cw-result-table-numeric concordance-distribution-occurrences",
  "numeric cw-result-table-numeric concordance-distribution-rate",
  'share.className = "numeric cw-result-table-numeric"',
]) {
  assert(distribution.includes(numericWitness), `Distribution must use regular numeric role: ${numericWitness}`);
}

assert(lines.includes("concordance-left cw-result-table-kwic"));
assert(lines.includes("concordance-node-cell cw-result-table-kwic"));
assert(lines.includes("concordance-right cw-result-table-kwic"));
const kwicRule = ruleBody(".cw-result-table-kwic");
assert.match(kwicRule, /font-family:\s*var\(--cw-font-corpus\)/);
assert.match(kwicRule, /font-weight:\s*var\(--cw-weight-regular\)/);
const concordanceStyles = readFileSync(new URL("../src/styles/features/concordance.css", import.meta.url), "utf8");
const distributionStart = concordanceStyles.indexOf("\n.concordance-distribution-panel {");
assert(distributionStart >= 0 && concordanceStyles.indexOf("\n.concordance-collocation-controls {") > distributionStart);
assert.doesNotMatch(
  concordanceStyles.slice(distributionStart),
  /font-family:\s*var\(--cw-font-mono\)/,
  "Collocates and Distribution must remain in the UI sans stack",
);

assert(concordance.includes("export const CONCORDANCE_DEFAULT_PAGE_SIZE = 24;"));
assert.match(
  html,
  /id="concordance-page-size-input" type="number" min="1" max="500" step="1" value="24"/,
);
assert(concordanceState.includes("pageSize: CONCORDANCE_DEFAULT_PAGE_SIZE"));
assert(lines.includes("dom.concordancePageSizeInput.value = pageSize.toString()"));
assert(concordanceShared.includes("limit: workbenchState.lines.pageSize"));

for (const paginationWitness of [
  'id="frequency-page-status" class="cw-result-table-pagination-status"',
  'id="concordance-page-status" class="cw-result-table-pagination-status"',
  'id="concordance-collocations-more-status" class="cw-result-table-pagination-status"',
]) {
  assert(html.includes(paginationWitness), `${paginationWitness} must use shared status typography`);
}
assert(distribution.includes('status.className = "cw-result-table-pagination-status"'));
