/**
 * Decisions in Prepare while the texts or their repeated passages are being read again. A decision
 * is stored, or its control is disabled. None is ignored.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { state, type ActiveProject } from "../../src/app/state";
import type { CleaningConfig } from "../../src/generated/CleaningConfig";
import type { PreparationExclusions } from "../../src/generated/PreparationExclusions";
import type { ProjectSource } from "../../src/generated/ProjectSource";
import type { SourceSpeakerLabels } from "../../src/generated/SourceSpeakerLabels";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { invoke } from "../../src/features/prepare/ipc";
import { initPreparation } from "../../src/features/prepare/screen/controller";

vi.mock("../../src/features/prepare/ipc", () => ({ invoke: vi.fn(), listen: vi.fn(async () => () => undefined) }));
vi.mock("../../src/features/analyse/workbench/build", () => ({
  analysisBuildState: () => ({ building: false, progress: null }), analysisStatus: () => "not-built", handleBuildAnalysisCorpus: vi.fn(),
}));
vi.mock("../../src/features/prepare/cleaning/finder-decisions", () => ({ syncDecisionsWithActiveRules: vi.fn(async () => undefined) }));
vi.mock("../../src/features/prepare/corpus/controller", () => ({
  loadCorpusFromProjectSources: vi.fn(), openDirectoryFromPicker: vi.fn(), openFilesFromPicker: vi.fn(), openSourcePdfHandlingDialog: vi.fn(),
}));
vi.mock("../../src/app/system-ipc", () => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn() }));

const paths = [0, 1, 2].map(i => `/project/text${i}.html`);
const ann = { label: { form: "colon", name: "Ann" }, count: 2, tokens: 2 };

/** The core, with the commands named in `held` waiting until they are let go. */
class Core {
  held = new Set<string>();
  refuse = "";
  /** Whether each reading of the repeated passages was of the extraction of HTML files. */
  scans: boolean[] = [];
  settings: CleaningConfig | null = null;
  exclusions = new Map<string, PreparationExclusions>();
  labels = new Map<string, SourceSpeakerLabels>();
  private waiting: Array<() => void> = [];
  private sequence = 0;
  private digest: string | null = null;

  hold(...commands: string[]) { commands.forEach(command => this.held.add(command)); }
  letGo() { this.held.clear(); this.waiting.splice(0).forEach(go => go()); }
  isWaiting() { return this.waiting.length > 0; }

  private report() {
    return { set: { version: 1, entries: [] }, digest: this.digest, applied: [...this.exclusions.values()], speakerLabels: [], textsNotApplied: 0 };
  }

  async answer(command: string, args: Record<string, unknown>): Promise<unknown> {
    if (this.held.has(command)) await new Promise<void>(resolve => this.waiting.push(resolve));
    if (command === this.refuse) throw new Error("The disk is full.");
    const places = paths.map((_, text) => ({ text, start: 0, end: 0 }));
    switch (command) {
      case "query_project_sources_command": return { total_count: paths.length, items: paths.map((path, i): ProjectSource => ({
        id: String(i), path, file_name: `text${i}.html`, extension: "html", kind: "html", status: "text_extracted",
        reason_codes: [], extraction_route: "html", pdf_profile: null, ocr_quality: null,
        added_at: "2026-12-28T00:00:00Z", last_checked_at: null, last_processed_at: null,
      })) };
      case "read_prepare_exclusions_command": return this.report();
      case "scan_repeated_passages_command":
        this.scans.push((args.cleaningConfig as CleaningConfig).extract_html);
        return { texts: paths, lines: [], passages: [{
        kind: "notice", reason: "legal_vocabulary", place: "start", first: "Copyright notice", last: "Copyright notice",
        lines: 1, varying: 0, position: 1, words: 6, texts: 3, textsTotal: 3, places,
      }] };
      case "preparation_text_summaries_command": return (args.sourcePaths as string[]).map(sourcePath => {
        const spans = this.exclusions.get(sourcePath)?.ranges ?? [];
        return { sourcePath, lines: 2, before: 5, after: spans.length ? 3 : 5, speakers: 0, spans };
      });
      case "preparation_blocks_command":
        return [{ kind: "kept", start: 0, lines: ["Copyright notice", "Ann: two three"], was: [] }];
      case "replace_prepare_exclusions_command":
        for (const entry of args.exclusions as PreparationExclusions[]) {
          if (entry.ranges.length) this.exclusions.set(entry.sourcePath, entry);
          else this.exclusions.delete(entry.sourcePath);
        }
        this.digest = String(++this.sequence);
        return this.report();
      case "replace_speaker_labels_command":
        for (const entry of args.labels as SourceSpeakerLabels[]) this.labels.set(entry.sourcePath, entry);
        this.digest = String(++this.sequence);
        return this.report();
      case "speaker_labels_command": return (args.sourcePaths as string[]).map(sourcePath =>
        ({ sourcePath, speakers: true, found: [ann], chosen: this.labels.get(sourcePath)?.labels.length ? [ann] : [], notApplied: false }));
      case "speaker_label_places_command": return { labels: [], places: [] };
      case "cleaning_rule_effect_command": return { rule: args.rule, removed: 0, changed: 1, texts: 3, example: paths[0] };
      case "save_prepare_settings_command": this.settings = args.cleaningConfig as CleaningConfig; return null;
      case "preparation_literal_counts_command":
        return { custom: (args.cleaningConfig as CleaningConfig).remove_patterns.map(() => 1), markup: [{ pattern: "&amp;", replacement: "&", count: 3 }] };
      case "cancel_repeated_artifacts_command": return null;
      default: throw new Error(`Unmocked command ${command}`);
    }
  }
}

const pause = () => new Promise(resolve => setTimeout(resolve, 20));
const loaded = () => window.dispatchEvent(new Event("corpuswright:prepare-loaded"));

const loading = () => { state.currentCorpusVersion = 0; window.dispatchEvent(new Event("corpuswright:prepare-loading")); };

let root: HTMLElement | null = null;
/** The screen is made once, and each case opens a project of its own. */
function screen() {
  if (root) return root;
  const reference = new DOMParser().parseFromString(readFileSync("index.html", "utf8").replace(/<head>[\s\S]*?<\/head>/i, ""), "text/html");
  document.body.replaceChildren(reference.querySelector("#prepare-workbench")!);
  const article = document.querySelector("#preparation article")!;
  Object.defineProperty(article, "clientHeight", { value: 600 });
  Object.defineProperty(article, "clientWidth", { value: 640 });
  initPreparation();
  root = document.querySelector<HTMLElement>("#preparation")!;
  return root;
}

async function open(core = new Core(), read = true) {
  const root = screen();
  state.activeProject = { name: "Fixture", rootPath: "/project" } as ActiveProject;
  state.currentCorpusVersion = 1;
  state.activeView = "prepare";
  state.activeCleaningConfig = createDefaultCleaningConfig();
  vi.mocked(invoke).mockImplementation(async (command, args) => core.answer(command, (args ?? {}) as Record<string, unknown>) as never);
  loaded();
  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const tab = (name: string) => find(`#prep-tab-${name}`)!.click();
  await vi.waitFor(() => expect(find(".prep-top p")!.textContent).toContain("15 tokens."));
  if (read) await vi.waitFor(() => expect(find("article [data-action]")).not.toBeNull());
  return { core, find, tab };
}

type Screen = Awaited<ReturnType<typeof open>>;

/** Each decision: where it is, its control, and whether the project has it. */
const decisions: Record<string, { tab: string; control: string; type?: string; stored(core: Core): boolean }> = {
  "a passage": { tab: "repeated", control: '.prep-pass [data-action="exclude:0"]', stored: core => core.exclusions.size === 3 },
  "all of a kind": { tab: "repeated", control: '[data-action="bulk:notice"]', stored: core => core.exclusions.size === 3 },
  "a passage in the text": { tab: "repeated", control: 'article [data-action="exclude:0"]', stored: core => core.exclusions.size === 3 },
  "speaker labels": { tab: "speakers", control: '[data-action="speakers"]', stored: core => core.labels.size === 3 },
  "a rule": { tab: "cleaning", control: '[data-field="rule:lowercase"]', stored: core => core.settings?.lowercase === true },
  "inline markup": { tab: "cleaning", control: '[data-field="markup"]', stored: core => core.settings?.replace_patterns.length === 1 },
};

const changeExtraction = (held: string) => ({ core, find, tab }: Screen) => {
  tab("cleaning");
  core.hold(held);
  find('[data-action="option:extract_html=true"]')!.click();
};

const readings: Record<string, (screen: Screen) => void> = {
  "the texts of the project are loaded": ({ core }) => { core.hold("query_project_sources_command"); loading(); loaded(); },
  "the repeated passages of a loaded project are read": ({ core }) => {
    core.hold("scan_repeated_passages_command");
    loading(); state.currentCorpusVersion = 2; loaded();
  },
  "the least number of texts changes": ({ core, find, tab }) => {
    tab("repeated");
    core.hold("scan_repeated_passages_command");
    const field = find<HTMLInputElement>('[data-field="minimum"]')!;
    field.value = "2";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  },
  "another extraction is being saved": changeExtraction("save_prepare_settings_command"),
  "the exclusions of another extraction are being read": changeExtraction("read_prepare_exclusions_command"),
  "the repeated passages of another extraction are being read": changeExtraction("scan_repeated_passages_command"),
};

afterEach(() => {
  state.activeProject = null;
  loaded();
});

describe.each(Object.entries(readings))("while %s", (_, begin) => {
  it.each(Object.entries(decisions))("%s is stored, or cannot be chosen", async (_, { tab, control, stored }) => {
    const screen = await open();
    screen.tab(tab);
    await vi.waitFor(() => expect(screen.find(control)).not.toBeNull());
    begin(screen);
    await vi.waitFor(() => expect(screen.core.isWaiting()).toBe(true));
    screen.tab(tab);
    await pause();
    const button = screen.find<HTMLButtonElement | HTMLInputElement>(control);
    const offered = button !== null && !button.disabled;
    if (offered) button.click();
    screen.core.letGo();
    if (offered) await vi.waitFor(() => expect(stored(screen.core)).toBe(true));
    // What was disabled can be chosen afterwards.
    else if (state.currentCorpusVersion !== 0)
      await vi.waitFor(() => expect(screen.find<HTMLButtonElement | HTMLInputElement>(control)!.disabled).toBe(false));
  });
});

it("excludes a passage at once while another number of texts is read", async () => {
  const screen = await open();
  screen.tab("repeated");
  readings["the least number of texts changes"](screen);
  await vi.waitFor(() => expect(screen.core.isWaiting()).toBe(true));
  screen.find('.prep-pass [data-action="exclude:0"]')!.click();
  await vi.waitFor(() => expect(screen.core.exclusions.size).toBe(3));
  expect(screen.core.isWaiting()).toBe(true);
  await vi.waitFor(() => expect(screen.find(".prep-top p")!.textContent).toContain("6 excluded."));
  screen.core.letGo();
  await vi.waitFor(() => expect(screen.find('.prep-pass [data-action="retain:0"]')).not.toBeNull());
});

it("keeps the decisions disabled when the text is drawn again", async () => {
  const screen = await open();
  changeExtraction("scan_repeated_passages_command")(screen);
  await vi.waitFor(() => expect(screen.core.isWaiting()).toBe(true));
  await pause();
  screen.tab("repeated");
  screen.find('[data-action="processed"]')!.click();
  screen.find('[data-action="original"]')!.click();
  expect(screen.find<HTMLButtonElement>('article [data-action="exclude:0"]')!.disabled).toBe(true);
  screen.core.letGo();
  await vi.waitFor(() => expect(screen.find<HTMLButtonElement>('article [data-action="exclude:0"]')!.disabled).toBe(false));
});

it("offers the decisions again when another extraction cannot be saved", async () => {
  const screen = await open();
  screen.tab("repeated");
  screen.core.refuse = "save_prepare_settings_command";
  changeExtraction("scan_repeated_passages_command")(screen);
  await vi.waitFor(() => expect(screen.find('[role="alert"]')!.textContent).toContain("The disk is full."));
  screen.core.letGo();
  screen.tab("repeated");
  await vi.waitFor(() => expect(screen.find<HTMLButtonElement>('.prep-pass [data-action="exclude:0"]')!.disabled).toBe(false));
  expect(state.activeCleaningConfig.extract_html).toBe(false);
});

it("keeps an exclusion, a rule and another extraction that follow each other at once", async () => {
  const screen = await open();
  screen.tab("cleaning");
  await vi.waitFor(() => expect(screen.find('[data-field="rule:lowercase"]')).not.toBeNull());
  screen.core.hold("save_prepare_settings_command");
  screen.find('[data-field="rule:lowercase"]')!.click();
  screen.tab("repeated");
  screen.find('.prep-pass [data-action="exclude:0"]')!.click();
  screen.tab("cleaning");
  screen.find('[data-action="option:extract_html=true"]')!.click();
  screen.find('[data-field="rule:normalize_unicode"]')!.click();
  screen.core.letGo();
  await vi.waitFor(() => expect(screen.core.settings).toMatchObject({ lowercase: true, extract_html: true, normalize_unicode: true }));
  expect(screen.core.exclusions.size).toBe(3);
});

it("reads the passages of an extraction that is chosen while the project is loaded", async () => {
  const screen = await open();
  screen.tab("cleaning");
  screen.core.hold("read_prepare_exclusions_command");
  loading(); state.currentCorpusVersion = 3; loaded();
  await vi.waitFor(() => expect(screen.core.isWaiting()).toBe(true));
  await vi.waitFor(() => expect(screen.find<HTMLButtonElement>('[data-action="option:extract_html=true"]')!.disabled).toBe(false));
  screen.core.scans = [];
  screen.find('[data-action="option:extract_html=true"]')!.click();
  await pause();
  screen.core.letGo();
  screen.tab("repeated");
  await vi.waitFor(() => expect(screen.find<HTMLButtonElement>('.prep-pass [data-action="exclude:0"]')!.disabled).toBe(false));
  expect(screen.core.scans).toEqual([true]);
});

it("offers no passage of a project that opens until they are read", async () => {
  const core = new Core();
  core.hold("scan_repeated_passages_command");
  const { find, tab } = await open(core, false);
  tab("repeated");
  expect(core.isWaiting()).toBe(true);
  expect(find('[data-action^="exclude:"], [data-action^="bulk:"]')).toBeNull();
  core.letGo();
  await vi.waitFor(() => expect(find('.prep-pass [data-action="exclude:0"]')).not.toBeNull());
});

/** After another extraction is chosen, the texts cannot be read. */
async function unreadable(failed: string) {
  const screen = await open();
  screen.tab("cleaning");
  screen.core.refuse = failed;
  screen.find('[data-action="option:extract_html=true"]')!.click();
  const read = () => screen.find<HTMLButtonElement>('[data-action="read"]')!;
  await vi.waitFor(() => expect(read().hidden).toBe(false));
  return { ...screen, read, said: () => screen.find('[role="alert"]')!.textContent };
}

it("says that the texts could not be read, and reads them again", async () => {
  const { core, find, tab, read, said } = await unreadable("read_prepare_exclusions_command");
  expect(said()).toBe("The texts could not be read. Exclusions and speaker labels are unavailable until they are read. Error: The disk is full.");
  expect(core.settings?.extract_html).toBe(true);
  tab("repeated");
  await pause();
  // Nothing done in the meantime takes the message away.
  expect(said()).toContain("could not be read");
  expect(find<HTMLButtonElement>('.prep-pass [data-action="exclude:0"]')!.disabled).toBe(true);
  read().click();
  await vi.waitFor(() => expect(read().hidden).toBe(false));
  expect(said()).toContain("could not be read");
  core.refuse = "";
  read().click();
  await vi.waitFor(() => expect(find<HTMLButtonElement>('.prep-pass [data-action="exclude:0"]')!.disabled).toBe(false));
  expect(find(".prep-alert")!.hidden).toBe(true);
  find('.prep-pass [data-action="exclude:0"]')!.click();
  await vi.waitFor(() => expect(core.exclusions.size).toBe(3));
  tab("speakers");
  find('[data-action="speakers"]')!.click();
  await vi.waitFor(() => expect(core.labels.size).toBe(3));
});

it("reads the texts with the next change of the settings, after a reading that failed", async () => {
  const { core, find, tab, read } = await unreadable("read_prepare_exclusions_command");
  core.refuse = "";
  find('[data-field="rule:lowercase"]')!.click();
  await vi.waitFor(() => expect(core.settings).toMatchObject({ lowercase: true, extract_html: true }));
  await vi.waitFor(() => expect(read().hidden).toBe(true));
  tab("repeated");
  await vi.waitFor(() => expect(find<HTMLButtonElement>('.prep-pass [data-action="exclude:0"]')!.disabled).toBe(false));
});

it("reads the texts again when a project is opened and they cannot be read", async () => {
  const core = new Core();
  core.refuse = "read_prepare_exclusions_command";
  const { find, tab } = await open(core, false);
  const read = find<HTMLButtonElement>('[data-action="read"]')!;
  await vi.waitFor(() => expect(read.hidden).toBe(false));
  core.refuse = "";
  read.click();
  tab("repeated");
  await vi.waitFor(() => expect(find<HTMLButtonElement>('.prep-pass [data-action="exclude:0"]')!.disabled).toBe(false));
  expect(find(".prep-alert")!.hidden).toBe(true);
});

describe("a scan that is cancelled in a browser", () => {
  beforeEach(() => { document.documentElement.dataset.surface = "browser-app"; });
  afterEach(() => { delete document.documentElement.dataset.surface; });

  /** The calculation ends the scan with an error, as the desktop does. */
  function leave({ core, find }: Screen) {
    const button = find<HTMLButtonElement>('[data-action="stop-scan"]')!;
    expect(button.hidden).toBe(false);
    core.refuse = "scan_repeated_passages_command";
    button.click();
    core.letGo();
  }

  it("leaves the passages and the number of texts as they were", async () => {
    const screen = await open();
    screen.tab("repeated");
    const before = screen.find("#file-list")!.innerHTML;
    const field = screen.find<HTMLInputElement>('[data-field="minimum"]')!;
    const minimum = field.value;
    field.focus();
    readings["the least number of texts changes"](screen);
    expect(field.value).not.toBe(minimum);
    await vi.waitFor(() => expect(screen.core.isWaiting()).toBe(true));
    leave(screen);
    await vi.waitFor(() => expect(field.value).toBe(minimum));
    expect(screen.find("#file-list")!.innerHTML).toBe(before);
    expect(screen.find<HTMLButtonElement>('[data-action="stop-scan"]')!.hidden).toBe(true);
    expect(screen.find(".prep-alert")!.hidden).toBe(true);
    expect(screen.find(".prep-top small")!.textContent).not.toContain("Scanning");
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("cancel_repeated_artifacts_command");
  });

  it("offers the scan again when there was none before it", async () => {
    const core = new Core();
    core.hold("scan_repeated_passages_command");
    const screen = await open(core, false);
    screen.tab("repeated");
    await vi.waitFor(() => expect(core.isWaiting()).toBe(true));
    leave(screen);
    await vi.waitFor(() => expect(screen.find("#file-list")!.textContent).toContain("The repeated passages have not been scanned."));
    expect(screen.find(".prep-alert")!.hidden).toBe(true);
    core.refuse = "";
    screen.find('[data-action="scan"]')!.click();
    await vi.waitFor(() => expect(screen.find('.prep-pass [data-action="exclude:0"]')).not.toBeNull());
  });
});

it("scans the texts again after a scan of another extraction that failed", async () => {
  const screen = await open();
  screen.tab("cleaning");
  screen.core.refuse = "scan_repeated_passages_command";
  screen.find('[data-action="option:extract_html=true"]')!.click();
  await vi.waitFor(() => expect(screen.find('[role="alert"]')!.textContent).toContain("The disk is full."));
  screen.tab("repeated");
  await vi.waitFor(() => expect(screen.find("#file-list")!.textContent).toContain("The repeated passages have not been scanned."));
  screen.core.refuse = "";
  screen.find('[data-action="scan"]')!.click();
  await vi.waitFor(() => expect(screen.find<HTMLButtonElement>('.prep-pass [data-action="exclude:0"]')!.disabled).toBe(false));
});

it("keeps the list and its number of texts when another number cannot be scanned", async () => {
  const screen = await open();
  screen.tab("repeated");
  await vi.waitFor(() => expect(screen.find('.prep-pass [data-action="exclude:0"]')).not.toBeNull());
  const field = screen.find<HTMLInputElement>('[data-field="minimum"]')!;
  screen.core.refuse = "scan_repeated_passages_command";
  field.value = "2";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(screen.find('[role="alert"]')!.textContent).toContain("The disk is full."));
  expect(screen.find<HTMLInputElement>('[data-field="minimum"]')!.value).toBe("3");
  expect(screen.find<HTMLButtonElement>('.prep-pass [data-action="exclude:0"]')!.disabled).toBe(false);
});

describe("a control that is pressed", () => {
  const press = (target: HTMLElement) => target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  const release = (target: HTMLElement) => target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));

  it.each(["a click", "no click"])("stays where it is until it is released, with %s", async ending => {
    const core = new Core();
    core.hold("cleaning_rule_effect_command");
    const screen = await open(core);
    screen.tab("cleaning");
    await vi.waitFor(() => expect(core.isWaiting()).toBe(true));
    const list = screen.find("#file-list")!;
    const before = list.innerHTML;
    expect(before).toContain("Evaluating rules");
    const box = screen.find<HTMLInputElement>('[data-field="rule:lowercase"]')!;
    screen.find("#prep-tab-cleaning")!.focus();
    press(box);
    box.focus();
    core.letGo();
    await pause();
    await pause();
    expect(list.innerHTML).toBe(before);
    release(box);
    if (ending === "a click") box.click();
    await vi.waitFor(() => expect(list.textContent).not.toContain("Evaluating rules"));
    expect(box.checked).toBe(ending === "a click");
    expect(core.settings?.lowercase ?? false).toBe(ending === "a click");
  });
});
