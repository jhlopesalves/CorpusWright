export const groups = [
  ['Character normalisation', [
    ['normalize_unicode', 'Normalise Unicode', 'Canonical composition (NFC). Accents and case are preserved.'],
    ['expand_ligatures', 'Expand typographic ligatures', 'ﬁ and ﬂ become fi and fl.'],
    ['remove_invisible_controls', 'Remove invisible characters', 'Soft hyphens, zero-width spaces, byte-order marks and control characters.'],
    ['replace_diacritics', 'Remove diacritics', 'Conflates distinct forms: Portuguese avó and avô both become avo.'],
    ['lowercase', 'Convert to lower case', 'Also affects the concordance. Type counts are case-insensitive by default.']]],
  ['Whitespace and line breaks', [
    ['normalize_whitespace_line_endings', 'Normalise whitespace', 'Trims lines and collapses repeated spaces and blank lines.'],
    ['repair_wrapped_pdf_line_breaks', 'Rejoin wrapped lines', 'Reconstructs paragraphs broken by a fixed line width. Paragraph boundaries are inferred.']]],
  ['Line exclusion', [
    ['remove_isolated_page_markers', 'Page numbers', 'Lines consisting solely of a page label: 23, - 23 -, Page 23, xiv.'],
    ['remove_figure_table_captions', 'Figure and table captions', 'Lines beginning with a caption label: Figure 1, Table 1, Tabela 1, Quadro 1.'],
    ['remove_url_only_lines', 'URLs', 'Lines consisting solely of a URL.'],
    ['remove_email_only_lines', 'Email addresses', 'Lines consisting solely of an email address.'],
    ['remove_doi_only_lines', 'DOIs', 'Lines consisting solely of a DOI.'],
    ['remove_obvious_extraction_noise', 'Extraction and OCR noise', 'Symbol sequences, markup fragments and illegible lines.'],
    ['remove_pdf_code_like_blocks', 'Source code', 'Code blocks extracted from PDF.'],
    ['remove_pdf_formula_like_lines', 'Formulae', 'Displayed formulae extracted from PDF.']]],
] as const;

import type { CleaningConfig } from "../../../generated/CleaningConfig";
import type { CleaningRuleEffect } from "../../../generated/CleaningRuleEffect";
import type { PreparationRule } from "../../../generated/PreparationRule";
import type { ProjectSource } from "../../../generated/ProjectSource";
import { invoke, open, save } from "../../../app/system-ipc";
import { normaliseCleaningConfigWithMigration } from "../cleaning/config";
import { choice, escape, plural } from "./view";

type Rule = typeof groups[number][1][number];
export const rules: Rule[] = groups.flatMap<Rule>(group => group[1]);
const hidden = {
  remove_pdf_page_labels: "PDF page labels", remove_pdf_symbol_heavy_artifacts: "PDF symbols",
  remove_repeated_pdf_headers_footers: "Repeated PDF headers and footers",
} as const;

export async function loadSettings() {
  const path = await open({ multiple: false, filters: [{ name: "JSON Config", extensions: ["json"] }] });
  if (!path) return;
  const value = JSON.parse(await invoke<string>("read_config_file_command", { path }));
  return normaliseCleaningConfigWithMigration(value?.cleaning_config ?? value).config;
}

export async function saveSettings(config: CleaningConfig) {
  const path = await save({ defaultPath: "corpuswright-cleaning-config.json", filters: [{ name: "JSON Config", extensions: ["json"] }] });
  if (path) await invoke("save_config_file_command", { path, content: JSON.stringify(config, null, 2) });
}

/** Markup left inside a line, with the text it stands for and its occurrences. */
export interface InlineMarkup {
  pattern: string;
  replacement: string;
  count: number;
}

const converts = (config: CleaningConfig, { pattern, replacement }: InlineMarkup) =>
  config.replace_patterns.some(rule => rule.pattern === pattern && rule.replacement === replacement);

/** The settings with the conversion of inline markup on or off. Other replacements stay. */
export function convertMarkup(config: CleaningConfig, markup: InlineMarkup[], on: boolean): CleaningConfig {
  const others = config.replace_patterns.filter(rule =>
    !markup.some(({ pattern, replacement }) => rule.pattern === pattern && rule.replacement === replacement));
  return { ...config, replace_patterns: on
    ? [...others, ...markup.map(({ pattern, replacement }) => ({ pattern, replacement }))] : others };
}

export function cleaning(config: CleaningConfig, sources: ProjectSource[], count: number,
  effects: Map<PreparationRule, CleaningRuleEffect>, occurrences: Map<string, number>, markup: InlineMarkup[], draft: string, expanded: boolean) {
  const kinds = new Set(sources.map(source => source.kind));
  const idle = (key: PreparationRule) => {
    const effect = effects.get(key);
    return effects.size === rules.length && !config[key] && effect && !(effect.removed + effect.changed);
  };
  const checkbox = (key: keyof CleaningConfig, name: string) =>
    `<input type="checkbox" data-field="rule:${key}" ${config[key] ? "checked" : ""}><b>${name}</b>`;
  const line = ([key, name, about]: Rule) => {
    const effect = effects.get(key);
    const n = effect ? effect.removed + effect.changed : 0;
    return `<div class="prep-rule"><label>${checkbox(key, name)}<small>${about}</small></label>
      ${n ? `<button class="prep-effect" data-action="example:${key}">${plural(n, "line")} affected</button>`
        : `<span class="prep-effect">${effect ? "No lines affected" : "Counting"}</span>`}</div>`;
  };
  let html = '<p class="prep-lead">Rules apply to the processed text; source files are not modified. Each figure gives the lines affected by a rule applied independently.</p>';
  if (effects.size < rules.length) html += `<p class="prep-empty" role="status">Evaluating rules on ${plural(count, "text")}: ${effects.size} of ${rules.length}</p>`;
  const found = markup.reduce((sum, { count }) => sum + count, 0);
  const converted = markup.length > 0 && markup.every(entry => converts(config, entry));
  // Shown only in a corpus that has such markup, like the settings for PDF and Word files.
  const conversion = found || converted ? `<div class="prep-rule"><label><input type="checkbox" data-field="markup" ${converted ? "checked" : ""}><b>Convert HTML entities and line breaks</b>
    <small>&amp;nbsp;, &amp;amp;, &amp;lt;, &amp;gt;, &amp;quot; and &amp;apos; become their characters, and &lt;br&gt; a space.</small></label>
    <span class="prep-effect">${plural(found, "occurrence")}</span></div>` : "";
  for (const [name, group] of groups) {
    const lines = group.filter(([key]) => !idle(key)).map(line).join("") + (group === groups[0][1] ? conversion : "");
    if (lines) html += `<h3 class="prep-sub">${name}</h3>` + lines;
  }
  const quiet = rules.filter(([key]) => idle(key));
  if (quiet.length) html += `<details ${expanded ? "open" : ""}><summary>${plural(quiet.length, "rule")} with no effect on this corpus</summary>${quiet.map(line).join("")}</details>`;
  const extra = (Object.keys(hidden) as (keyof typeof hidden)[]).filter(key => config[key]);
  if (extra.length) html += '<h3 class="prep-sub">Loaded from a file</h3>' + extra.map(key =>
    `<div class="prep-rule"><span>${hidden[key]}</span><button class="prep-plain" data-action="disable:${key}">Remove</button></div>`).join("");
  html += `<h3 class="prep-sub">Custom exclusions</h3><p class="prep-lead">Literal strings excluded from all texts.</p>
    <form><input aria-label="String to exclude" data-field="literal" value="${escape(draft)}"><button class="prep-plain">Add</button></form>`;
  const literal = (value: string, i: number) => {
    const count = occurrences.get(value);
    return `<div class="prep-rule"><q>${escape(value)}</q><div><span class="prep-effect">${count == null ? "Counting" : plural(count, "occurrence")}</span>
      <button class="prep-plain" data-action="drop:${i}" aria-label="Remove ${escape(value)}">Remove</button></div></div>`;
  };
  html += config.remove_patterns.map(literal).join("");
  html += config.removal_rules.map((rule, i) => `<div class="prep-rule"><span>${escape(rule.label)}</span><button class="prep-plain" data-action="forget:${i}">Remove</button></div>`).join("");
  const heading = (name: string) => `<h3 class="prep-sub">${name}</h3>`;
  const option = (key: keyof CleaningConfig, name: string, values: Record<string, string>) =>
    `<div class="prep-option"><span>${name}</span>${choice(name, `option:${key}=${config[key]}`,
      Object.fromEntries(Object.entries(values).map(([value, label]) => [`option:${key}=${value}`, label])))}</div>`;
  if (kinds.has("pdf")) html += heading("PDF extraction")
    + option("pdf_text_source", "Text source", { EmbeddedText: "Embedded text", ForceOcr: "Full OCR all pages" })
    + option("pdf_ocr_quality", "OCR quality", { Fast: "Fast", Balanced: "Balanced", HighQuality: "High quality" })
    + option("pdf_embedded_text_strategy", "Reading order", { PdfiumFlat: "As stored", PdfiumVisualSingleColumn: "Single column", PdfiumVisualColumnsExperimental: "Multiple columns (experimental)" });
  if (kinds.has("docx")) html += heading("Word extraction")
    + option("table_extraction_strategy", "Tables", { TabSeparated: "Tab-separated", FlattenParagraphs: "Paragraphs", Ignore: "Excluded" })
    + '<div class="prep-option"><span>Excluded elements</span><div class="prep-many">'
    + (["headers", "footers", "footnotes", "endnotes", "comments", "table_of_contents"] as const).map(name =>
      `<label class="prep-check"><input type="checkbox" data-field="rule:remove_${name}" ${config[`remove_${name}`] ? "checked" : ""}>${name[0].toUpperCase() + name.slice(1).replace(/_/g, " ")}</label>`).join("")
    + "</div></div>";
  if (kinds.has("html")) html += heading("HTML extraction") + option("extract_html", "Markup", { true: "Removed", false: "Retained" });
  return html;
}
