import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { state, type ActiveProject } from "../../src/app/state";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { invoke } from "../../src/features/prepare/ipc";
import { initPreparation } from "../../src/features/prepare/screen/controller";
import type { CountedSpeakerLabel } from "../../src/generated/CountedSpeakerLabel";
import type { ProjectSource } from "../../src/generated/ProjectSource";
import type { SourceSpeakerLabels } from "../../src/generated/SourceSpeakerLabels";
import type { SpeakerLabel } from "../../src/generated/SpeakerLabel";
import { labelNames, labelNodes, withoutLabelMarks } from "../../src/shared/speaker-labels";

vi.mock("../../src/features/prepare/ipc", () => ({ invoke: vi.fn(), listen: vi.fn(async () => () => undefined) }));
vi.mock("../../src/features/analyse/workbench/build", () => ({ analysisStatus: () => "not-built", handleBuildAnalysisCorpus: vi.fn() }));
vi.mock("../../src/features/prepare/cleaning/finder-decisions", () => ({ syncDecisionsWithActiveRules: vi.fn(async () => undefined) }));
vi.mock("../../src/features/prepare/corpus/controller", () => ({
  loadCorpusFromProjectSources: vi.fn(), openDirectoryFromPicker: vi.fn(), openFilesFromPicker: vi.fn(), openSourcePdfHandlingDialog: vi.fn(),
}));
vi.mock("../../src/app/system-ipc", () => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn() }));

/** A small core: a name and a colon at the beginning of a line are a label. */
const files: Record<string, string[]> = {
  "/project/a.txt": ["Ana: Good morning.", "Rui: Hello.", "Ana: And Rui: nothing.", "Rui: Yes."],
  "/project/b.txt": ["PT – Begin.", "A paragraph.", "PT – Continue."],
  "/project/c.txt": ["No one speaks here."],
};
const tokens = (text: string) => text.match(/\p{L}+/gu)?.length ?? 0;
const key = (label: SpeakerLabel) => `${label.form}:${label.name}`;
const written = (line: string, label: SpeakerLabel) =>
  line.startsWith(label.form === "colon" ? `${label.name}:` : label.name);
const lengthOf = (label: SpeakerLabel) => label.name.length + (label.form === "colon" ? 1 : 0);
const counted = (path: string, labels: SpeakerLabel[]): CountedSpeakerLabel[] => labels.map(label => {
  const count = files[path]!.filter(line => written(line, label)).length;
  return { label, count, tokens: count * tokens(label.name) };
});
const colon = (name: string): SpeakerLabel => ({ form: "colon", name });

let stored: SourceSpeakerLabels[] = [];
let digest: string | null = null;
let changed: SourceSpeakerLabels[][] = [];
let refused = false;

function core(command: string, args: Record<string, unknown>): unknown {
  const chosen = (path: string) => stored.find(entry => entry.sourcePath === path)?.labels ?? [];
  const report = () => ({ set: { version: 1, entries: [] }, digest, applied: [], speakerLabels: stored, textsNotApplied: 0 });
  switch (command) {
    case "query_project_sources_command": {
      const items = Object.keys(files).map((path, i): ProjectSource => ({
        id: String(i), path, file_name: path.split("/").at(-1)!, extension: "txt", kind: "txt", status: "text_extracted",
        reason_codes: [], extraction_route: "plain_text", pdf_profile: null, ocr_quality: null,
        added_at: "2026-12-26T00:00:00Z", last_checked_at: null, last_processed_at: null,
      }));
      return { items, total_count: items.length };
    }
    case "read_prepare_exclusions_command": return report();
    case "scan_repeated_passages_command": return { texts: Object.keys(files), passages: [], lines: [] };
    case "preparation_literal_counts_command": return { custom: [], markup: [] };
    case "cleaning_rule_effect_command": return { rule: args.rule, removed: 0, changed: 0, texts: 0, example: null };
    case "preparation_text_summaries_command": return (args.sourcePaths as string[]).map(sourcePath => {
      const before = tokens(files[sourcePath]!.join(" "));
      const speakers = refused ? 0 : counted(sourcePath, chosen(sourcePath)).reduce((sum, item) => sum + item.tokens, 0);
      return { sourcePath, lines: files[sourcePath]!.length, before, after: before - speakers, speakers, spans: [] };
    });
    case "preparation_blocks_command":
      return [{ kind: "kept", start: 0, was: [], lines: files[args.sourcePath as string] }];
    case "speaker_labels_command": return (args.sourcePaths as string[]).flatMap(sourcePath => {
      const found = sourcePath === "/project/a.txt" ? counted(sourcePath, [colon("Ana"), colon("Rui")]) : [];
      const left = counted(sourcePath, chosen(sourcePath));
      return found.length || left.length
        ? [{ sourcePath, speakers: found.length > 0, found, chosen: left, notApplied: refused && left.length > 0 }] : [];
    });
    case "speaker_label_places_command": {
      const path = args.sourcePath as string;
      const known = new Map([...(path === "/project/a.txt" ? [colon("Ana"), colon("Rui")] : []), ...chosen(path)]
        .map(label => [key(label), label]));
      const labels = [...known.values()];
      return { labels, places: files[path]!.flatMap((line, at) => {
        const label = labels.findIndex(item => written(line, item));
        return label < 0 ? [] : [{ label, line: at, start: 0, end: lengthOf(labels[label]!) }];
      }) };
    }
    case "written_speaker_labels_command": {
      const label: SpeakerLabel = { form: "written", name: args.written as string };
      const texts = (args.sourcePaths as string[]).filter(path => counted(path, [label])[0]!.count > 0);
      if (!texts.includes(args.sourcePath as string)) return [];
      return [{ labels: counted(args.sourcePath as string, [label]), texts: texts.map(sourcePath => ({ sourcePath, labels: [label] })),
        count: texts.reduce((sum, path) => sum + counted(path, [label])[0]!.count, 0) }];
    }
    case "replace_speaker_labels_command": {
      expect((args.cleaningConfig as { prepare_exclusions_digest?: string }).prepare_exclusions_digest ?? null).toBe(digest);
      const labels = args.labels as SourceSpeakerLabels[];
      changed.push(labels);
      stored = [...stored.filter(entry => !labels.some(({ sourcePath }) => sourcePath === entry.sourcePath)),
        ...labels.filter(entry => entry.labels.length > 0)];
      digest = String(changed.length);
      return report();
    }
    default: throw new Error(`Unmocked command ${command}`);
  }
}

async function openSpeakers() {
  stored = []; digest = null; changed = []; refused = false;
  const reference = new DOMParser().parseFromString(readFileSync("index.html", "utf8").replace(/<head>[\s\S]*?<\/head>/i, ""), "text/html");
  document.body.replaceChildren(reference.querySelector("#prepare-workbench")!);
  const article = document.querySelector("#preparation article")!;
  Object.defineProperty(article, "clientHeight", { value: 600 });
  Object.defineProperty(article, "clientWidth", { value: 640 });
  state.activeProject = { name: "Interviews", rootPath: "/project" } as ActiveProject;
  state.currentCorpusVersion = 1;
  state.activeView = "prepare";
  state.activeCleaningConfig = createDefaultCleaningConfig();
  vi.mocked(invoke).mockImplementation(async (command, args) => core(command, (args ?? {}) as Record<string, unknown>) as never);
  initPreparation();
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
  const root = document.querySelector<HTMLElement>("#preparation")!;
  await vi.waitFor(() => expect(root.querySelector("#prep-tab-speakers small")!.textContent).toBe("2"));
  root.querySelector<HTMLElement>("#prep-tab-speakers")!.click();
  const one = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const total = () => one(".prep-top p").textContent;
  return { root, one, total };
}

afterEach(() => {
  state.activeProject = null;
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
});

it("counts everything until the person leaves the speaker labels out, and counts them again", async () => {
  const { root, one, total } = await openSpeakers();
  await vi.waitFor(() => expect(total()).toContain("21 tokens. No exclusions."));
  expect(one(".prep-found p").textContent).toBe("Speaker labels found in 1 of 3 texts.");
  expect(changed).toEqual([]);
  expect([...root.querySelectorAll(".prep-speaker-rows q")].map(name => name.textContent)).toEqual(["Ana", "Rui"]);

  one(".prep-act").click();
  await vi.waitFor(() => expect(total()).toContain("17 tokens. No exclusions."));
  expect(changed).toEqual([[{ sourcePath: "/project/a.txt", labels: [colon("Ana"), colon("Rui")] }]]);
  expect(one(".prep-state small").textContent).toContain("4 tokens of speaker labels are not counted.");
  expect(one(".prep-act").textContent).toBe("Count the speaker labels");

  one<HTMLInputElement>('[data-field="speaker-one:0.1"]').click();
  await vi.waitFor(() => expect(total()).toContain("19 tokens."));
  expect(stored).toEqual([{ sourcePath: "/project/a.txt", labels: [colon("Ana")] }]);
  expect(one<HTMLInputElement>('[data-field="speaker-group:0"]').indeterminate).toBe(true);
  one(".prep-act").click();
  await vi.waitFor(() => expect(total()).toContain("17 tokens."));
  one(".prep-act").click();
  await vi.waitFor(() => expect(total()).toContain("21 tokens."));
  expect(stored).toEqual([]);
});

it("shows in grey the labels that are not counted, and never a name inside the speech", async () => {
  const { root, one, total } = await openSpeakers();
  one('[data-action="speaker-go:0.1"]').click();
  await vi.waitFor(() => expect(root.querySelectorAll("article .is-focused")).toHaveLength(2));
  expect(root.querySelectorAll("article .speaker-label")).toHaveLength(0);
  one(".prep-act").click();
  await vi.waitFor(() => expect(root.querySelectorAll("article .speaker-label")).toHaveLength(4));
  expect([...root.querySelectorAll("article .speaker-label")].map(label => label.textContent)).toEqual(["Ana:", "Rui:", "Ana:", "Rui:"]);
  expect(one("article [data-line='3']").textContent).toBe("Ana: And Rui: nothing.");
  await vi.waitFor(() => expect(total()).toContain("17 tokens."));
});

it("leaves out a label that the person writes, and removes it without a trace", async () => {
  const { root, one, total } = await openSpeakers();
  await vi.waitFor(() => expect(root.querySelector('.prep-bare [data-action="text:1"]')).not.toBeNull());
  one('.prep-bare [data-action="text:1"]').click();
  await vi.waitFor(() => expect(root.querySelector("#prep-written")).not.toBeNull());
  const write = (value: string) => {
    const field = one<HTMLInputElement>("#prep-written");
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  write("XX");
  await vi.waitFor(() => expect(one(".prep-write").textContent).toContain("No paragraph of this text begins with it."));
  write("PT –");
  await vi.waitFor(() => expect(one(".prep-write .prep-act").textContent).toBe("Leave out PT, 2 times"));
  expect(changed).toEqual([]);
  one(".prep-write .prep-act").click();
  await vi.waitFor(() => expect(total()).toContain("19 tokens."));
  expect(stored).toEqual([{ sourcePath: "/project/b.txt", labels: [{ form: "written", name: "PT –" }] }]);
  await vi.waitFor(() => expect(root.querySelectorAll("article .speaker-label")).toHaveLength(2));
  await vi.waitFor(() => expect(one("#prep-tab-speakers small").textContent).toBe("3"));
  expect(one<HTMLInputElement>("#prep-written").value).toBe("");

  const group = [...root.querySelectorAll<HTMLElement>("[data-action^='speaker-open:']")].find(item => item.textContent!.includes("b.txt"))!;
  if (group.getAttribute("aria-expanded") === "false") group.click();
  await vi.waitFor(() => expect(root.querySelector("[data-action^='speaker-undo:']")).not.toBeNull());
  one("[data-action^='speaker-undo:']").click();
  await vi.waitFor(() => expect(total()).toContain("21 tokens."));
  expect(stored).toEqual([]);
  await vi.waitFor(() => expect(one("#prep-tab-speakers small").textContent).toBe("2"));
});

it("says when a cleaning rule keeps the labels in the counts", async () => {
  const { one, total } = await openSpeakers();
  refused = true;
  one(".prep-act").click();
  await vi.waitFor(() => expect(one(".prep-state small").textContent)
    .toContain("Speaker labels are counted in 1 text, because a cleaning rule changes them."));
  expect(total()).toContain("21 tokens.");
});

it("draws a label in its own element and takes the marks out of a copy", () => {
  const marked = "said. \uFDD0Rui:\uFDD1 Yes, \uFDD0Ana (10:15):\uFDD1 No";
  const draw = (text: string) => { const box = document.createElement("p"); box.append(...labelNodes(text)); return box; };
  expect(draw(marked).textContent).toBe("said. Rui: Yes, Ana (10:15): No");
  expect([...draw(marked).querySelectorAll(".speaker-label")].map(label => label.textContent)).toEqual(["Rui:", "Ana (10:15):"]);
  // The context of a line can begin or end inside a label.
  expect([...draw("ui:\uFDD1 Yes. \uFDD0An").querySelectorAll(".speaker-label")].map(label => label.textContent)).toEqual(["ui:", "An"]);
  expect(withoutLabelMarks(marked)).toBe("said. Rui: Yes, Ana (10:15): No");
  expect(labelNames(["A"])).toBe("A");
  expect(labelNames(["A", "B", "C", "D", "E"])).toBe("A, B, C, D and E");
  expect(labelNames(Array.from({ length: 16 }, (_, i) => `S${i}`))).toBe("S0, S1, S2, S3 and 12 more");
});
