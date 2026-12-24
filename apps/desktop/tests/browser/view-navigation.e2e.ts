import { expect } from "@wdio/globals";
import { knownAnswers } from "../known-corpus.js";
import { buildAnalysis, openProject, panes, project, startApplication, view, type View } from "./application.js";

const views = Object.keys(panes) as View[];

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
    await view("corpus").click();
    await expect($("h1=Analysis not built")).toBeDisplayed({ withinViewport: true });
    await expect($(panes.corpus).$("button=Build analysis")).toBeDisplayed({ withinViewport: true });
    await view("words").click();
    await expect($(panes.words).$("h1=Analysis not built")).toBeDisplayed({ withinViewport: true });
    await expect($(panes.words).$("button=Build analysis")).toBeDisplayed({ withinViewport: true });
    await view("search").click();
    await expect($("#analyse-build-button")).toBeDisplayed({ withinViewport: true });
    await expect($("#analyse-status-chip")).toHaveText("Surface analysis not built");
    await buildAnalysis(false);
    for (const name of ["corpus", "words"] as const) {
      await view(name).click();
      await expect($(panes[name]).$(".corpus-stale p")).toHaveText("Settings changed since the last build.");
      await expect($(panes[name]).$("button=Rebuild analysis")).toBeDisplayed({ withinViewport: true });
    }
    for (const id of ["#analyse-build-button", "#analyse-status-chip", "#analyse-input-banner"]) {
      await expect($(id)).not.toBeDisplayed();
    }
    await view("search").click();
    await expect($("#analyse-build-button")).toBeDisplayed({ withinViewport: true });
    await expect($("#analyse-status-chip")).toHaveText("Surface analysis stale");
    await expect($("#analyse-input-banner")).toBeDisplayed({ withinViewport: true });
  });

  it("stays on the view chosen while the analysis is built", async () => {
    await openProject();
    await view("words").click();
    const build = await browser.tauri.mock("build_analysis_corpus_command");
    await build.mockResolvedValue(knownAnswers.overview);
    await $(panes.words).$("button=Build analysis").click();
    await expect($(".words-table")).toHaveText(expect.stringContaining("garden"));
    await expectOnlyView("words");
  });

  it("keeps the query, the filters and the scroll position of each view", async () => {
    await openProject();
    await buildAnalysis();
    await browser.setWindowSize(1200, 480);
    const scrollTo = (top: number, scroller = "#analyse-workbench") => browser.execute((value, selector) => {
      document.querySelector(selector)!.scrollTop = value;
    }, top, scroller);
    const scrollTop = (scroller = "#analyse-workbench") =>
      browser.execute((selector) => document.querySelector(selector)!.scrollTop, scroller);

    await scrollTo(400, panes.corpus);
    await view("words").click();
    await expect($(".words-table")).toHaveText(expect.stringContaining("garden"));
    await $("aria/Match").selectByAttribute("value", "startsWith");
    await $(".field-number input").click();
    await browser.keys(["Control", "a"]);
    await browser.keys(["2", "Tab"]);
    await scrollTo(120, panes.words);
    await view("search").click();
    await $("#concordance-query-input").setValue("garden path");
    await scrollTo(60);
    await view("prepare").click();
    await $('[data-field="filter"]').setValue("a.txt");

    await view("corpus").click();
    expect(await scrollTop(panes.corpus)).toBe(400);
    await view("words").click();
    expect(await scrollTop(panes.words)).toBe(120);
    await expect($("aria/Match")).toHaveValue("startsWith");
    await expect($(".field-number input")).toHaveValue("2");
    await view("search").click();
    expect(await scrollTop()).toBe(60);
    await expect($("#concordance-query-input")).toHaveValue("garden path");
    await view("prepare").click();
    await expect($('[data-field="filter"]')).toHaveValue("a.txt");
  });

  it("is reached with Tab and moved through with the arrows", async () => {
    await openProject();
    await browser.execute(() => document.querySelector<HTMLElement>("#app-menu-button")!.focus());
    for (const name of views) {
      await browser.keys("Tab");
      await expect(view(name)).toBeFocused();
    }
    await browser.keys("Tab");
    await expect($("#settings-button")).toBeFocused();
    await browser.keys("Tab");
    await expect($("#theme-toggle")).toBeFocused();
    await browser.keys(["Shift", "Tab"]);
    await expect($("#settings-button")).toBeFocused();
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
      "Export cleaned corpus…",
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
