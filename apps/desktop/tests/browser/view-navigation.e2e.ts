import { expect } from "@wdio/globals";
import type { ProjectSource } from "../../src/generated/ProjectSource.js";
import { builtCorpus, frequencyPage } from "./built-corpus.js";

const project = {
  name: "Garden texts",
  rootPath: "/tmp/corpuswright-browser/garden-texts",
  manifestPath: "/tmp/corpuswright-browser/garden-texts/corpuswright.json",
  projectVersion: 1,
  sourceRoots: [],
  language: "en",
  description: null,
};

const panes = {
  prepare: "#prepare-workbench",
  corpus: "#analyse-overview-pane",
  words: "#frequency-list-pane",
  search: "#concordance-pane",
};
type View = keyof typeof panes;
const views = Object.keys(panes) as View[];

const view = (name: View) => $(`[data-view="${name}"]`);

/** Load the application afresh, with one recent project and the given text size. */
async function startApplication(fontSize = 16): Promise<void> {
  await browser.tauri.restoreAllMocks();
  await browser.url("/?browser-workflow=1");
  await browser.execute((name, rootPath, size) => {
    localStorage.setItem("corpuswright.recentProjects.v1", JSON.stringify({
      version: 1,
      projects: [{ name, rootPath, lastOpenedAt: "2026-10-05T12:00:00Z" }],
    }));
    localStorage.setItem("corpuswright.appearance.v1", JSON.stringify({
      themeFamilyId: "wright", themeVariant: "light", fontSize: size,
    }));
  }, project.name, project.rootPath, fontSize);
  await browser.url("/?browser-workflow=1");
}

async function openProject(name = project.name): Promise<void> {
  const sources: ProjectSource[] = builtCorpus.documents.map((text, index) => ({
    id: `source-${index}`,
    path: `${project.rootPath}/${text.name}`,
    file_name: text.name,
    extension: "txt",
    kind: "txt",
    status: "text_extracted",
    reason_codes: [],
    extraction_route: "plain_text",
    pdf_profile: null,
    ocr_quality: null,
    added_at: "2026-10-05T12:00:00Z",
    last_checked_at: null,
    last_processed_at: null,
  }));
  const count = sources.length;
  const summary = {
    total_count: count,
    loadable_count: count,
    extracted_text_count: count,
    processed_count: 0,
    warning_count: 0,
    status_counts: {
      unprocessed: 0, ready_to_process: 0, needs_ocr: 0, text_extracted: count,
      text_extracted_with_warnings: 0, processed: 0, processed_with_warnings: 0, failed: 0,
    },
    kind_counts: { pdf: 0, docx: 0, txt: count, html: 0, unknown: 0 },
  };
  const replies: Record<string, unknown> = {
    open_corpus_project_command: { ...project, name },
    load_repeated_artifact_decisions_command: '{"version":1,"decisions":{}}',
    query_project_sources_command: {
      total_count: count, offset: 0, limit: 200, items: sources, summary, inventory_summary: summary,
    },
    load_project_source_records_command: {
      summary: { total_files: count, total_bytes: 60 }, corpusVersion: 1, recordCount: count,
    },
    compute_word_count_window_command: {
      totalWords: builtCorpus.totalTokens, skippedOcrMode: false, processedCount: count, totalCount: count,
    },
    get_annotation_cache_availability_command: { state: "missing", detail: null },
    query_frequency_list_command: frequencyPage,
    clear_corpus_command: null,
  };
  for (const [command, reply] of Object.entries(replies)) {
    const mock = await browser.tauri.mock(command);
    await mock.mockResolvedValue(reply);
  }
  await $(".recent-project-open").click();
  await expect(view("prepare")).toBeEnabled();
}

/** Build the analysis. The build is up to date when it carries the signature it was asked for. */
async function buildAnalysis(upToDate = true): Promise<void> {
  const build = await browser.tauri.mock("build_analysis_corpus_command");
  const signature = upToDate ? "args.request.buildSignature" : '"an earlier build"';
  await build.mockImplementation(new Function(
    "args",
    `return { ...${JSON.stringify(builtCorpus)}, buildSignature: ${signature} };`,
  ) as (...args: unknown[]) => unknown);
  await view("corpus").click();
  await $("#analyse-build-button").click();
  await expect($("#analyse-build-button")).toHaveText("Rebuild surface analysis");
}

async function expectOnlyView(current: View): Promise<void> {
  for (const name of views) {
    if (name === current) {
      await expect(view(name)).toHaveAttribute("aria-current", "page");
      await expect($(panes[name])).toBeDisplayed();
    } else {
      await expect(view(name)).not.toHaveAttribute("aria-current");
      await expect($(panes[name])).not.toBeDisplayed();
    }
  }
}

describe("views in the bar", () => {
  beforeEach(async () => {
    await browser.setWindowSize(1200, 800);
    await startApplication();
  });

  it("opens the workbench that belongs to each view", async () => {
    await openProject();
    await expectOnlyView("prepare");
    for (const name of [...views].reverse()) {
      await view(name).click();
      await expectOnlyView(name);
    }
  });

  it("keeps the planned views visible and inert", async () => {
    await openProject();
    await view("words").click();
    expect(await $$(".frame-view-planned").map((button) => button.getText()))
      .toEqual(["N-grams Planned", "Export Planned"]);
    for (const button of await $$(".frame-view-planned")) {
      await expect(button).toBeDisplayed();
      await expect(button).toBeDisabled();
      await browser.execute((element: HTMLElement) => element.click(), button);
    }
    await expectOnlyView("words");
  });

  it("shows the build button and the state of the analysis in every analytical view", async () => {
    await openProject();
    for (const name of ["corpus", "words", "search"] as const) {
      await view(name).click();
      await expect($("#analyse-build-button")).toBeDisplayed({ withinViewport: true });
      await expect($("#analyse-status-chip")).toHaveText("Surface analysis not built");
    }
    await buildAnalysis(false);
    for (const name of ["corpus", "words", "search"] as const) {
      await view(name).click();
      await expect($("#analyse-build-button")).toBeDisplayed({ withinViewport: true });
      await expect($("#analyse-status-chip")).toHaveText("Surface analysis stale");
      await expect($("#analyse-input-banner")).toBeDisplayed({ withinViewport: true });
    }
  });

  it("stays on the view chosen while the analysis is built", async () => {
    await openProject();
    await view("words").click();
    const build = await browser.tauri.mock("build_analysis_corpus_command");
    await build.mockResolvedValue(builtCorpus);
    await $("#analyse-build-button").click();
    await expect($("#frequency-table-body")).toHaveText(expect.stringContaining("garden"));
    await expectOnlyView("words");
  });

  it("keeps the query, the filters and the scroll position of each view", async () => {
    await openProject();
    await buildAnalysis();
    await browser.setWindowSize(1200, 480);
    const scrollTo = (top: number) => browser.execute((value) => {
      document.querySelector("#analyse-workbench")!.scrollTop = value;
    }, top);
    const scrollTop = () => browser.execute(() => document.querySelector("#analyse-workbench")!.scrollTop);

    await scrollTo(400);
    await view("words").click();
    await expect($("#frequency-table-body")).toHaveText(expect.stringContaining("garden"));
    await $("#frequency-search-input").setValue("gar");
    await $("#frequency-match-mode").selectByAttribute("value", "exact");
    await $("#frequency-min-input").setValue("2");
    await scrollTo(120);
    await view("search").click();
    await $("#concordance-query-input").setValue("garden path");
    await scrollTo(60);
    await view("prepare").click();
    await $("#search-input").setValue("a.txt");

    await view("corpus").click();
    expect(await scrollTop()).toBe(400);
    await view("words").click();
    expect(await scrollTop()).toBe(120);
    await expect($("#frequency-search-input")).toHaveValue("gar");
    await expect($("#frequency-match-mode")).toHaveValue("exact");
    await expect($("#frequency-min-input")).toHaveValue("2");
    await view("search").click();
    expect(await scrollTop()).toBe(60);
    await expect($("#concordance-query-input")).toHaveValue("garden path");
    await view("prepare").click();
    await expect($("#search-input")).toHaveValue("a.txt");
  });

  it("is reached with Tab and moved through with the arrows", async () => {
    await openProject();
    await browser.execute(() => document.querySelector<HTMLElement>("#app-menu-button")!.focus());
    for (const name of views) {
      await browser.keys("Tab");
      await expect(view(name)).toBeFocused();
    }
    await browser.keys("Tab");
    await expect($("#theme-toggle")).toBeFocused();
    await browser.keys(["Shift", "Tab"]);
    await expect(view("search")).toBeFocused();

    for (const [key, name] of [
      ["ArrowRight", "search"],
      ["ArrowLeft", "words"],
      ["ArrowLeft", "corpus"],
      ["ArrowRight", "words"],
      ["Home", "prepare"],
      ["ArrowLeft", "prepare"],
      ["End", "search"],
    ] as const) {
      await browser.keys(key);
      await expect(view(name)).toBeFocused();
      await expectOnlyView(name);
    }
  });

  it("opens the project menu with and without a project", async () => {
    const trigger = $("#app-menu-button");
    const always = [
      "New Project", "Open Project", "Open Folder as Project",
      "Export cleaned corpus…", "Appearance…", "About CorpusWright",
    ];
    const items = async () => (await $$("#app-menu .app-menu-item").map((item) => item.getText())).filter(Boolean);

    await expect(trigger).toHaveText("No project");
    for (const name of views) await expect(view(name)).toBeDisabled();
    await trigger.click();
    expect(await items()).toEqual(always);
    await expect($("#project-context")).not.toBeDisplayed();
    await browser.keys("Escape");
    await expect($("#app-menu")).not.toBeDisplayed();
    await expect(trigger).toBeFocused();

    await openProject();
    await expect(trigger).toHaveText(project.name);
    await trigger.click();
    expect(await items()).toEqual([...always.slice(0, 3), "Close Project", ...always.slice(3)]);
    await expect($("#project-context")).toHaveText(
      `${project.name}\nLanguage: English\n${project.rootPath}`,
    );
    await $("#menu-close-project").click();
    await expect(trigger).toHaveText("No project");
    await expect($("#app-menu")).not.toBeDisplayed();
    for (const name of views) await expect(view(name)).toBeDisabled();
  });

  for (const fontSize of [12, 16, 20]) {
    it(`fits in the window at a text size of ${fontSize}`, async () => {
      await startApplication(fontSize);
      await openProject("Parliamentary debates and committee reports, 1950 to 2020, second edition");
      for (const width of [760, 1024, 1200, 1920]) {
        await browser.setViewport({ width, height: 800 });
        const bar = await browser.execute(() => {
          const content = document.querySelector<HTMLElement>(".frame-bar-content")!;
          const shown = [...content.children].filter((element) => element.getClientRects().length > 0);
          const boxes = shown.map((element) => element.getBoundingClientRect());
          return {
            overflow: Math.max(
              content.scrollWidth - content.clientWidth,
              document.documentElement.scrollWidth - document.documentElement.clientWidth,
            ),
            overlap: boxes.some((box, index) => index > 0 && box.left < boxes[index - 1]!.right),
            height: content.getBoundingClientRect().height,
          };
        });
        expect({ width, ...bar }).toEqual({ width, overflow: 0, overlap: false, height: 60 });
        for (const name of views) await expect(view(name)).toBeDisplayed({ withinViewport: true });
        await expect($("#theme-toggle")).toBeDisplayed({ withinViewport: true });
        const planned = await $(".frame-view-planned").isDisplayed();
        expect(planned).toBe(await $(".frame-divider").isDisplayed());
        if (width >= 1200) expect(planned).toBe(true);
      }
    });
  }
});
