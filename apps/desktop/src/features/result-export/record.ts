import type { CleaningConfig } from "../../generated/CleaningConfig";
import type { CorpusOverview } from "../analyse/ipc";
import type { Scope } from "../analyse/scope/choice";
import type { RecordFields } from "./types";
import { rules, hidden } from "../prepare/screen/rules";
import { citation } from "../settings/view";
import config from "../../../src-tauri/tauri.conf.json";

export interface ResultContext {
  name: string;
  overview: CorpusOverview;
  config: CleaningConfig;
  version?: string;
  checksum?: string;
  address?: string;
  licence?: string;
  sourceCitation?: string;
  programVersion?: string;
  members?: readonly {name:string; version:string; checksum:string; licence:string; citation:string}[];
}

export const slug = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "corpus";

export function selectionRecord(scope: Scope): RecordFields {
  if (scope.ids === null) return [["Selection", "Whole corpus"]];
  return [["Selection", scope.name ?? "Selected texts"], ...(scope.subcorpus === null
    ? [["Text numbers", [...scope.ids].sort((a,b) => a-b).map(i => i+1).join(", ")] as [string,string]] : [])];
}

export function localDate(now: Date): string {
  return [now.getFullYear(), String(now.getMonth()+1).padStart(2,"0"), String(now.getDate()).padStart(2,"0")].join("-");
}

export function provenance(context: ResultContext, fields: RecordFields, now = new Date()): RecordFields {
  const { name, overview, version, checksum, address, licence, sourceCitation } = context;
  const program = context.programVersion ?? config.version;
  const result: RecordFields = [
    ["Corpus", name + (version ? " " + version : "")],
    ["Texts", String(overview.documentCount)],
    ["Tokens", String(overview.totalTokens)],
  ];
  for(const member of context.members??[])result.push(["Corpus, "+member.name,member.version],["Checksum (SHA-256), "+member.name,member.checksum],["Licence, "+member.name,member.licence],["Citation, "+member.name,member.citation]);
  if (checksum) result.push(["Checksum of the corpus (SHA-256)", checksum]);
  result.push(...fields);
  // No source path or project root is part of the record. The build's signature
  // and the cleaning settings describe the analysis, not a computer's folders.
  result.push(["Cleaning settings", cleaningNames(context.config)]);
  if (overview.build.tokenisation) result.push(["Tokenisation", overview.build.tokenisation]);
  if (overview.build.caseHandling) result.push(["Case handling", overview.build.caseHandling]);
  result.push(["Program", "CorpusWright " + program], ["Date", localDate(now)]);
  if (address) result.push(["Address of this result", address]);
  if (licence) result.push(["Licence of the texts", licence]);
  if (sourceCitation) result.push(["Citation of the corpus", sourceCitation]);
  result.push(["To cite the program", citation(program)]);
  return result;
}

/** Active rules use the labels of Prepare. Settings that are not in use are omitted. */
export function cleaningNames(config: CleaningConfig): string {
  const names: string[] = rules.filter(([key]) => config[key]).map(([,label]) => label);
  for (const [key, label] of Object.entries(hidden)) {
    if (config[key as keyof CleaningConfig]) names.push(label);
  }
  for (const key of ["headers","footers","footnotes","endnotes","comments","table_of_contents"] as const) {
    if (config[`remove_${key}`]) names.push("Exclude " + key.replace(/_/g," "));
  }
  if (config.extract_html) names.push("Markup: Removed");
  if (config.table_extraction_strategy !== "TabSeparated") names.push("Tables: " + (config.table_extraction_strategy === "Ignore" ? "Excluded" : "Paragraphs"));
  if (config.pdf_text_source !== "EmbeddedText") names.push("Full OCR all pages");
  if (config.pdf_embedded_text_strategy !== "PdfiumFlat") names.push(config.pdf_embedded_text_strategy === "PdfiumVisualSingleColumn" ? "Single column" : "Multiple columns (experimental)");
  if (config.prepare_exclusions_digest) names.push("Excluded passages");
  for (const text of config.remove_patterns) names.push("Exclude “"+text+"”");
  for (const rule of config.removal_rules) if (rule.enabled) names.push(rule.label);
  const markup = new Map([["&amp;","&"],["&lt;","<"],["&gt;",">"],["&quot;",'"'],["&apos;","'"],["&nbsp;"," "],
    ...["<br/>","<br>","<br />","<BR/>","<BR>","<BR />"].map(pattern=>[pattern," "] as [string,string])]);
  const converted = config.replace_patterns.filter(rule=>markup.get(rule.pattern)===rule.replacement);
  if (converted.length) names.push("Convert HTML entities and line breaks ("+converted.map(rule=>rule.pattern).join(", ")+")");
  for (const rule of config.replace_patterns) if (!converted.includes(rule)) names.push("Replace “"+rule.pattern+"” with “"+rule.replacement+"”");
  return names.join("; ") || "None";
}

export const count = (n: number|string): string => Number(n).toLocaleString("en-GB");
/** Word rates use grouped integers from 100 and three significant figures below. */
export const documentRate = (rate: number): string => rate >= 100
  ? Math.round(rate).toLocaleString("en-GB")
  : rate.toLocaleString("en-GB", { minimumSignificantDigits: 3, maximumSignificantDigits: 3 });
export const dpMeaning = "Deviation of proportions, near 0 when occurrences follow the lengths of the texts and near 1 when they are concentrated in few texts. DP can be high at low frequencies under random placement. Random DP is the mean at the same frequency and text lengths under independent placement with replacement.";
export const dpNote = "DP: "+dpMeaning[0].toLowerCase()+dpMeaning.slice(1);

/** The document note is separate from the detailed machine-readable record. */
export function documentNote(record: RecordFields, detail: string[], now: Date): string {
  const fields = new Map(record);
  const corpus = fields.get("Corpus")!;
  const groups = fields.get("Groups");
  const selection = fields.get("Selection");
  const selectedTexts = fields.get("Selected texts"), selectedTokens = fields.get("Selected tokens");
  const selectionKnown = selectedTexts !== undefined && selectedTokens !== undefined;
  const ngrams = fields.get("Screen")?.startsWith("N-grams,") === true;
  const incomplete = !selectionKnown && (ngrams || selectedTexts !== undefined || selectedTokens !== undefined);
  const extent = groups ?? (incomplete ? "" : [count(selectedTexts ?? fields.get("Texts")!)+" texts", count(selectedTokens ?? fields.get("Tokens")!)+" tokens"].join(", "));
  const scope = !groups && selection && selection !== "Whole corpus" ? selection : "";
  const cleaning = fields.get("Cleaning settings");
  const date = now.toLocaleDateString("en-GB", {day:"numeric", month:"long", year:"numeric"});
  const parts = [corpus + ".", [scope,extent].filter(Boolean).join(", ") ? [scope,extent].filter(Boolean).join(", ")+"." : "", ...detail].filter(Boolean);
  if (cleaning && cleaning !== "None") parts.push("Cleaning: "+cleaning+".");
  parts.push(fields.get("Program")+", "+date+".");
  return parts.join(" ");
}

/** Overall query dispersion belongs to the record and note, not each text or line. */
export function resultDp(dp: {dp: number; randomDp: number | null} | null) {
  return dp === null || dp.randomDp === null ? { record: [] as [string,string][], notes: [] as string[] } : {
    record: [["DP", String(dp.dp)], ["Random DP", String(dp.randomDp)], ["Dispersion", dpMeaning]] as [string,string][],
    notes: ["DP " + dp.dp.toFixed(2) + "; random DP " + dp.randomDp.toFixed(2) + ".", dpNote],
  };
}
