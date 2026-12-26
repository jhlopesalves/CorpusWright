import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { state, type ActiveProject } from "../../src/app/state";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { invoke } from "../../src/features/prepare/ipc";
import { initPreparation } from "../../src/features/prepare/screen/controller";
import { draw } from "../../src/features/prepare/screen/view";
import { Texts } from "../../src/features/prepare/screen/texts";
import { Reader } from "../../src/features/prepare/screen/reader";
import { Inspection } from "../../src/features/prepare/screen/inspection";
import { Passages } from "../../src/features/prepare/screen/passages";
import { cleaning, convertMarkup } from "../../src/features/prepare/screen/rules";
import { clearProjectSourceSelection, selectedProjectSources } from "../../src/features/prepare/sources";
import type { ProjectSource } from "../../src/generated/ProjectSource";
import type { PreparationExclusions } from "../../src/generated/PreparationExclusions";

vi.mock("../../src/features/prepare/ipc", () => ({ invoke: vi.fn(), listen: vi.fn(async () => () => undefined) }));
vi.mock("../../src/features/analyse/workbench/build", () => ({ analysisStatus: () => "not-built", handleBuildAnalysisCorpus: vi.fn() }));
vi.mock("../../src/features/prepare/cleaning/finder-decisions", () => ({ syncDecisionsWithActiveRules: vi.fn(async () => undefined) }));
vi.mock("../../src/features/prepare/corpus/controller", () => ({
  loadCorpusFromProjectSources: vi.fn(), openDirectoryFromPicker: vi.fn(), openFilesFromPicker: vi.fn(), openSourcePdfHandlingDialog: vi.fn(),
}));
vi.mock("../../src/app/system-ipc", () => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn() }));

const source = (i: number, status: ProjectSource["status"] = "text_extracted"): ProjectSource => ({
  id: String(i), path: `/project/group${i % 2}/text${i}.txt`, file_name: `text${i}.txt`,
  extension: "txt", kind: "txt", status, reason_codes: [], extraction_route: "plain_text", pdf_profile: null,
  ocr_quality: null, added_at: "2026-12-23T00:00:00Z", last_checked_at: null, last_processed_at: null,
});

it("keeps controls and focus in place and clears a mixed checkbox on the next answer", () => {
  const root = document.createElement("div"); document.body.append(root);
  draw(root, '<section><input data-field="query" value="old"><input type="checkbox" data-field="line:0" aria-checked="mixed"></section>');
  const active = root.querySelector<HTMLInputElement>('[data-field="query"]')!;
  const checkbox = root.querySelector<HTMLInputElement>('[data-field="line:0"]')!;
  active.focus(); active.value = "typing";
  expect(checkbox.indeterminate).toBe(true);
  draw(root, '<section><input data-field="query" value="old"><input type="checkbox" data-field="line:0" checked aria-checked="true"></section>');
  expect(root.querySelector('[data-field="query"]')).toBe(active);
  expect(document.activeElement).toBe(active);
  expect(active.value).toBe("typing");
  expect(root.querySelector('[data-field="line:0"]')).toBe(checkbox);
  expect(checkbox.checked).toBe(true);
  expect(checkbox.indeterminate).toBe(false);
  root.remove();
});

it("limits a large list to opened groups and pages, and keeps unavailable sources visible", () => {
  const sources = Array.from({ length: 10_000 }, (_, i) => source(i));
  sources[0] = { ...source(0, "needs_ocr"), kind: "pdf" };
  const list = new Texts(sources);
  const passages = new Passages();
  const count = (html: string) => [...html.matchAll(/data-action="text:/g)].length;
  expect(count(list.render(passages, "", new Set()))).toBe(0);
  const group = [...list.groups.keys()][0];
  list.expanded.add(group);
  const html = list.render(passages, "", new Set());
  expect(count(html)).toBe(100);
  expect(html).toContain("Page images, pending OCR");
  list.limits.set(group, 200);
  expect(count(list.render(passages, "", new Set()))).toBe(200);
});

it("selects ranges, subcorpora and the whole list, also beyond what is drawn", () => {
  clearProjectSourceSelection();
  // Even numbers are in group0 and odd ones in group1: 5,000 texts in each, both closed at first.
  const list = new Texts(Array.from({ length: 10_000 }, (_, i) => source(i)), "/project");
  const passages = new Passages();
  const box = document.createElement("div");
  const state = (field: string) => {
    box.innerHTML = list.render(passages, "", new Set());
    const control = box.querySelector<HTMLInputElement>(`[data-field="${field}"]`)!;
    return control.getAttribute("aria-checked") === "mixed" ? "some" : control.checked ? "all" : "none";
  };
  const selected = () => selectedProjectSources().map(item => Number(item.id)).sort((a, b) => a - b);

  expect([state("all"), state("pack:0"), state("pack:1")]).toEqual(["none", "none", "none"]);
  expect(box.querySelector('[data-field="all"]')!.getAttribute("aria-label")).toBe("Select all texts");
  expect(box.querySelector('[data-field="pack:0"]')!.getAttribute("aria-label")).toBe("Select group0");
  expect(box.querySelectorAll('[data-field^="tick:"]')).toHaveLength(0);
  list.choose("pack:0", true, false, passages);
  expect(selected()).toHaveLength(5_000);
  expect([state("all"), state("pack:0"), state("pack:1")]).toEqual(["some", "all", "none"]);
  list.choose("all", true, false, passages);
  expect(selected()).toHaveLength(10_000);
  expect([state("all"), state("pack:1")]).toEqual(["all", "all"]);
  list.choose("all", false, false, passages);
  expect(selected()).toEqual([]);

  // A range runs either way, joins two subcorpora and always selects.
  const [first, second] = [...list.groups.values()].map(group => group.paths.map(path => list.index.get(path)!));
  list.choose(`tick:${first[7]}`, true, false, passages);
  list.choose(`tick:${first[4]}`, false, true, passages);
  expect(selected()).toEqual(first.slice(4, 8).sort((a, b) => a - b));
  expect(state("pack:0")).toBe("some");
  clearProjectSourceSelection();
  list.choose(`tick:${first[4_998]}`, true, false, passages);
  list.choose(`tick:${second[1]}`, true, true, passages);
  expect(selected()).toEqual([first[4_998], first[4_999], second[0], second[1]].sort((a, b) => a - b));

  // The boxes for many texts act on what the filter lets through; the others keep their state.
  clearProjectSourceSelection();
  list.choose("tick:1", true, false, passages);
  list.filter = "text999";
  expect(state("all")).toBe("none");
  list.choose("all", true, false, passages);
  expect(selected()).toEqual([1, 999, ...Array.from({ length: 10 }, (_, i) => 9_990 + i)]);
  expect([state("all"), state("pack:0")]).toEqual(["all", "all"]);
  list.choose("pack:0", false, false, passages);
  expect(selected()).toEqual([1, 999, 9_991, 9_993, 9_995, 9_997, 9_999]);
  list.filter = "";
  expect(state("all")).toBe("some");
  // A range cannot begin at a text that the filter hides.
  clearProjectSourceSelection();
  list.choose("tick:1", true, false, passages);
  list.filter = "text999";
  list.choose("tick:9995", true, true, passages);
  expect(selected()).toEqual([1, 9_995]);
  clearProjectSourceSelection();
});

it("draws one bar for a block, names its material and strikes no empty line", async () => {
  const root = document.createElement("aside");
  root.innerHTML = "<header></header><article></article>";
  document.body.append(root);
  const article = root.querySelector("article")!;
  Object.defineProperty(article, "clientHeight", { value: 600 });
  Object.defineProperty(article, "clientWidth", { value: 640 });
  const sources = [source(0), source(1), source(2)];
  const project = { name: "Blocks", rootPath: "/project" } as ActiveProject;
  state.activeProject = project;
  const texts = new Texts(sources, project.rootPath);
  const passages = new Passages();
  passages.load({ texts: sources.map(item => item.path), lines: [], passages: [{
    kind: "notice", reason: "legal_vocabulary", place: "start", first: "Notice", last: "Rights",
    lines: 2, varying: 0, position: 1, words: 6, texts: 3, textsTotal: 3,
    places: [0, 1, 2].map(text => ({ text, start: 0, end: 2 })),
  }] } as Parameters<Passages["load"]>[0]);
  const inspection = new Inspection(project, sources);
  const read = vi.spyOn(inspection, "blocks");
  const reader = new Reader(root);
  const sections = () => [...article.querySelectorAll("section")].map(section => section.className);

  read.mockResolvedValue([{ kind: "kept", start: 0, was: [], lines: ["Notice", "  ", "Rights", "Chapter one"] }]);
  await reader.open(sources[0].path, inspection, texts, passages);
  expect(sections()).toEqual(["found first", "found", "found last", "kept"]);
  expect(article.querySelector(".prep-reason span")!.textContent).toBe("2 lines repeated in 3 of 3 texts");
  expect(article.querySelector(".prep-reason button")!.textContent).toBe("Exclude");

  inspection.saved = new Map([[sources[0].path, [{ start: 0, end: 2 }]]]);
  read.mockResolvedValue([{ kind: "cut", start: 0, was: [], lines: ["Notice", "  ", "Rights"] },
    { kind: "kept", start: 3, was: [], lines: ["Chapter one"] }]);
  await reader.open(sources[0].path, inspection, texts, passages);
  expect(sections()).toEqual(["cut first", "cut", "cut last", "kept"]);
  expect(article.querySelector(".prep-reason span")!.textContent).toBe("Excluded. 2 lines repeated in 3 of 3 texts");
  expect(article.querySelector(".prep-reason button")!.textContent).toBe("Retain");
  expect([...article.querySelectorAll("p.blank")].map(line => line.getAttribute("data-line"))).toEqual(["2"]);

  // The place inside the project is shown and the whole path is its tooltip.
  const place = root.querySelector<HTMLElement>(".prep-title p")!;
  expect(place.textContent).toBe("group0");
  expect(place.title).toBe(sources[0].path);
  reader.close(); state.activeProject = null; root.remove();
});

it("separates the counts of a subcorpus and marks the whole row of the open text", () => {
  const sources = [source(0), source(1), source(2)];
  const list = new Texts(sources, "/project");
  const passages = new Passages();
  passages.load({ texts: sources.map(item => item.path), passages: [], lines: [{
    kind: "notice", reason: "legal_vocabulary", place: "start", words: 6, line: "Copyright notice", forms: 1,
    occurrences: 3, texts: 3, places: [0, 1, 2].map(text => ({ text, start: 0, end: 0 })),
  }] } as Parameters<Passages["load"]>[0]);
  list.summaries.set(sources[0].path, { sourcePath: sources[0].path, lines: 9, before: 5, after: 3, speakers: 0, spans: [{ start: 0, end: 0 }] });
  const box = document.createElement("div");
  box.innerHTML = list.render(passages, sources[0].path, new Set());
  expect(box.querySelector(".prep-group small")!.textContent).toBe("2 texts, 2 with candidates, 1 with exclusions");
  expect(box.querySelectorAll(".prep-source.current")).toHaveLength(1);
  expect(box.querySelector(".prep-source.current input[type=checkbox]")).not.toBeNull();
});

it("states the threshold of the scan and names the texts without a subcorpus", () => {
  const loose = { ...source(3), path: "/project/loose.txt", file_name: "loose.txt" };
  const list = new Texts([source(0), source(1), loose], "/project");
  const passages = new Passages();
  const box = document.createElement("div");
  box.innerHTML = list.render(passages, "", new Set());
  expect([...box.querySelectorAll(".prep-group b")].map(name => name.textContent)).toContain("Other texts");
  passages.load({ texts: [], passages: [], lines: [] } as Parameters<Passages["load"]>[0]);
  box.innerHTML = passages.render(new Map());
  expect(box.querySelector(".prep-lead")!.textContent!.replace(/\s+/g, " "))
    .toBe("Lines recurring in at least texts, or at least five times, grouped by probable type. The classification is heuristic.");
  box.innerHTML = passages.tools(list.groups);
  expect(box.textContent).toContain("Other texts");
});

it("offers one conversion for the markup left inside the lines, only where there is some", () => {
  const markup = [
    { pattern: "<br>", replacement: " ", count: 12 }, { pattern: "&lt;", replacement: "<", count: 0 },
    { pattern: "&amp;", replacement: "&", count: 1_000 },
  ];
  const config = createDefaultCleaningConfig();
  const box = document.createElement("div");
  const draw = (settings: typeof config, found: typeof markup) => {
    box.innerHTML = cleaning(settings, [], 3, new Map(), new Map([["Page", 7]]), found, "", false);
    return box.querySelector<HTMLInputElement>('[data-field="markup"]');
  };
  expect(draw(config, markup)!.checked).toBe(false);
  const row = box.querySelector('[data-field="markup"]')!.closest(".prep-rule")!;
  expect(row.querySelector(".prep-effect")!.textContent).toBe("1,012 occurrences");
  expect(row.querySelector("small")!.textContent)
    .toBe("&nbsp;, &amp;, &lt;, &gt;, &quot; and &apos; become their characters, and <br> a space.");
  expect(draw(config, markup.map(entry => ({ ...entry, count: 0 })))).toBeNull();
  expect(draw(config, [])).toBeNull();

  // Every form is converted, also those that a text added later may have, and other settings stay.
  const own = { ...config, remove_patterns: ["Page"], replace_patterns: [{ pattern: "colour", replacement: "color" }] };
  const on = convertMarkup(own, markup, true);
  expect(on.replace_patterns).toEqual([...own.replace_patterns, ...markup.map(({ pattern, replacement }) => ({ pattern, replacement }))]);
  expect(draw(on, markup)!.checked).toBe(true);
  expect(draw(on, markup.map(entry => ({ ...entry, count: 0 })))!.checked).toBe(true);
  expect(box.querySelector('[data-action="drop:0"]')!.closest(".prep-rule")!.textContent).toContain("7 occurrences");
  expect(convertMarkup(on, markup, true)).toEqual(on);
  expect(convertMarkup(on, markup, false)).toEqual(own);
});

it("opens the new Prepare panel, applies and restores repeated material, and saves a rule immediately", async () => {
  const reference = new DOMParser().parseFromString(readFileSync("index.html", "utf8").replace(/<head>[\s\S]*?<\/head>/i, ""), "text/html");
  document.body.replaceChildren(reference.querySelector("#prepare-workbench")!);
  state.activeProject = { name: "Fixture", rootPath: "/project" } as ActiveProject;
  state.currentCorpusVersion = 1;
  state.activeView = "prepare";
  state.activeCleaningConfig = createDefaultCleaningConfig();
  const sources = [source(0), source(1), source(2)];
  const paths = sources.map(item => item.path);
  let stored: PreparationExclusions[] = [];
  let digest: string | null = null;
  let sequence = 0;
  let writing = false;
  let prematureReads = 0;
  let failNextRead = false;
  let holdNextRead = false;
  let rejectLate: ((error: Error) => void) | undefined;
  const report = () => ({ set: { version: 1, entries: [] }, digest, applied: stored, speakerLabels: [], textsNotApplied: 0 });
  const mock = vi.mocked(invoke);
  mock.mockImplementation(async (command, args) => {
    switch (command) {
      case "query_project_sources_command": return { items: sources, total_count: sources.length };
      case "read_prepare_exclusions_command": return report();
      case "scan_repeated_passages_command": return { texts: paths, passages: [{
        kind: "notice", reason: "legal_vocabulary", place: "start", first: "One two three", last: "One two three",
        lines: 1, varying: 0, position: 1, words: 9, texts: 3, textsTotal: 3,
        places: paths.map((_, text) => ({ text, start: 1, end: 1 })),
      }], lines: [{ kind: "notice", reason: "legal_vocabulary", place: "start", words: 6, line: "Copyright notice", forms: 1, occurrences: 3, texts: 3, places: paths.map((_, text) => ({ text, start: 0, end: 0 })) }] };
      case "preparation_text_summaries_command": return (args!.sourcePaths as string[]).map(sourcePath => {
        const spans = stored.find(item => item.sourcePath === sourcePath)?.ranges ?? [];
        return { sourcePath, lines: 2, before: 5, after: spans.length ? 3 : 5, speakers: 0, spans };
      });
      case "preparation_blocks_command":
        if (writing) { prematureReads++; throw new Error("Read during exclusion write"); }
        expect((args!.cleaningConfig as { prepare_exclusions_digest?: string }).prepare_exclusions_digest ?? null).toBe(digest);
        if (holdNextRead) {
          holdNextRead = false;
          return new Promise((_, reject) => { rejectLate = reject; });
        }
        if (failNextRead) { failNextRead = false; throw new Error("Current reader failure"); }
        return [{ kind: "kept", start: 0, lines: ["Copyright notice", "One two three"], was: [] }];
      case "replace_prepare_exclusions_command": {
        expect((args!.cleaningConfig as { prepare_exclusions_digest?: string }).prepare_exclusions_digest ?? null).toBe(digest);
        writing = true;
        await new Promise(resolve => setTimeout(resolve, 15));
        stored = args!.exclusions as PreparationExclusions[];
        digest = String(++sequence);
        writing = false;
        return report();
      }
      case "cleaning_rule_effect_command": return { rule: args!.rule, removed: 0, changed: 1, texts: 3, example: paths[0] };
      case "save_prepare_settings_command": return null;
      case "speaker_labels_command": return [];
      case "speaker_label_places_command": return { labels: [], places: [] };
      case "preparation_literal_counts_command":
        return { custom: (args!.cleaningConfig as { remove_patterns: string[] }).remove_patterns.map(() => 7), markup: [{ pattern: "<br>", replacement: " ", count: 12 }, { pattern: "&amp;", replacement: "&", count: 3 }] };
      default: throw new Error(`Unmocked command ${command}`);
    }
  });
  initPreparation();
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
  const root = document.querySelector("#preparation")!;
  const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
  await vi.waitFor(() => expect(root.querySelector(".prep-top p")!.textContent).toContain("15 tokens. No exclusions."));
  expect(sequence).toBe(0);
  click("#prep-tab-repeated");
  await vi.waitFor(() => expect(root.querySelector('[data-field="line:1"]')).not.toBeNull());
  const checkbox = root.querySelector<HTMLInputElement>('[data-field="line:1"]')!;
  checkbox.click();
  await vi.waitFor(() => expect(root.querySelector(".prep-top p")!.textContent).toContain("9 tokens. 6 excluded."));
  expect(sequence).toBe(1);
  expect(root.querySelector<HTMLInputElement>('[data-field="line:1"]')!.checked).toBe(true);
  root.querySelector<HTMLInputElement>('[data-field="line:1"]')!.click();
  await vi.waitFor(() => expect(root.querySelector(".prep-top p")!.textContent).toContain("15 tokens. No exclusions."));
  expect(sequence).toBe(2);

  // A reader request issued before the edits can fail after both have saved.
  // The two new reader requests must wait for the writes, and the old failure
  // must not appear in the alert even though the project is still open.
  holdNextRead = true;
  click('[data-action="go:0"]');
  await vi.waitFor(() => expect(rejectLate).toBeTypeOf("function"));
  click('[data-action="exclude:0"]');
  click('[data-field="line:1"]');
  await vi.waitFor(() => expect(sequence).toBe(4));
  await vi.waitFor(() => expect(root.querySelector(".prep-top small")!.textContent).not.toContain("Updating"));
  expect(prematureReads).toBe(0);
  expect(stored).toHaveLength(paths.length);
  expect(stored.every(item => item.ranges.length === 1 && item.ranges[0].start === 0 && item.ranges[0].end === 1)).toBe(true);
  rejectLate!(new Error("Preparation exclusions have changed"));
  await new Promise(resolve => setTimeout(resolve, 0));
  const alert = root.querySelector<HTMLElement>('[role="alert"]')!;
  expect(alert.textContent).toBe("");
  expect(alert.parentElement!.hidden).toBe(true);

  // Genuine current errors remain visible, can be dismissed, and clear after
  // the next successful action rather than requiring a project reload.
  failNextRead = true;
  click('[data-action="go:0"]');
  await vi.waitFor(() => expect(alert.textContent).toContain("Current reader failure"));
  expect(alert.parentElement!.hidden).toBe(false);
  click('[data-action="dismiss"]');
  expect(alert.parentElement!.hidden).toBe(true);
  failNextRead = true;
  click('[data-action="go:0"]');
  await vi.waitFor(() => expect(alert.textContent).toContain("Current reader failure"));
  click('[data-action="go:0"]');
  await vi.waitFor(() => expect(alert.parentElement!.hidden).toBe(true));
  click("#prep-tab-cleaning");
  await vi.waitFor(() => expect(root.querySelector('[data-field="rule:lowercase"]')).not.toBeNull());
  click('[data-field="rule:lowercase"]');
  await vi.waitFor(() => expect(mock.mock.calls.some(([command, args]) => command === "save_prepare_settings_command" && (args?.cleaningConfig as { lowercase: boolean }).lowercase)).toBe(true));

  // The markup inside the lines is converted by one box, and the texts are not counted again.
  const saved = () => (mock.mock.calls.filter(([command]) => command === "save_prepare_settings_command").at(-1)![1]!.cleaningConfig as { replace_patterns: object[] }).replace_patterns;
  const reads = () => mock.mock.calls.filter(([command]) => command === "preparation_literal_counts_command").length;
  await vi.waitFor(() => expect(root.querySelector('[data-field="markup"]')).not.toBeNull());
  expect(saved()).toEqual([]);
  const before = reads();
  click('[data-field="markup"]');
  await vi.waitFor(() => expect(saved()).toEqual([{ pattern: "<br>", replacement: " " }, { pattern: "&amp;", replacement: "&" }]));
  expect(root.querySelector<HTMLInputElement>('[data-field="markup"]')!.checked).toBe(true);
  click('[data-field="markup"]');
  await vi.waitFor(() => expect(saved()).toEqual([]));
  await vi.waitFor(() => expect(root.querySelector(".prep-top small")!.textContent).not.toContain("Updating"));
  expect(reads()).toBe(before);

  // A failed PDF stays in the inventory but must not keep its old token summary.
  await vi.waitFor(() => expect(root.querySelector(".prep-top p")!.textContent).toContain("9 tokens. 6 excluded."));
  sources[2].status = "failed";
  state.currentCorpusVersion++;
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
  await vi.waitFor(() => expect(root.querySelector(".prep-top p")!.textContent).toContain("6 tokens. 4 excluded."));
  expect(root.querySelector(".prep-top p")!.textContent).toContain("2 texts");
  state.activeProject = null;
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
});

it("finds every occurrence in a hundred thousand lines without rendering every line", async () => {
  const root = document.createElement("aside");
  root.innerHTML = "<header></header><article></article>";
  document.body.append(root);
  const article = root.querySelector("article")!;
  Object.defineProperty(article, "clientHeight", { value: 600 });
  Object.defineProperty(article, "clientWidth", { value: 640 });
  const item = source(0);
  const texts = new Texts([item]);
  const project = { name: "Long text", rootPath: "/project" } as ActiveProject;
  state.activeProject = project;
  const inspection = new Inspection(project, [item]);
  vi.spyOn(inspection, "blocks").mockResolvedValue([{ kind: "kept", start: 0, was: [],
    lines: Array.from({ length: 100_000 }, (_, i) => i === 0 || i === 99_999 ? "Needle" : `Line ${i + 1}`),
  }]);
  const passages = new Passages();
  const reader = new Reader(root);
  await reader.open(item.path, inspection, texts, passages);
  expect(article.querySelectorAll("[data-row]").length).toBeLessThan(300);
  reader.query = "needle";
  reader.layout(inspection, passages);
  expect(root.querySelector('.prep-find [role="status"]')!.textContent).toBe("2");
  reader.step(1);
  expect(article.querySelector("[data-line='100000'] mark.current")?.textContent).toBe("Needle");
  expect(article.querySelectorAll("[data-row]").length).toBeLessThan(300);
  reader.close();
  state.activeProject = null;
  root.remove();
});
