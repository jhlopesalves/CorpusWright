import { expect } from "@wdio/globals";
import { knownAnswers } from "../known-corpus.js";
import { buildAnalysis, openProject, project, startApplication, view } from "./application.js";

const figure = (id: string) => $(`.corpus-figure[data-figure="${id}"]`);
const tip = (id: string) => figure(id).$(".corpus-tip");
const focus = (selector: string) => browser.execute(
  (target) => document.querySelector<HTMLElement | SVGElement>(target)!.focus(), selector,
);

interface SavedFile {
  path: string;
  content: string;
}

/** Answer the dialog with the name it proposes, and keep what is written. */
async function catchSavedFiles(): Promise<() => Promise<SavedFile[]>> {
  const dialog = await browser.tauri.mock("plugin:dialog|save");
  await dialog.mockImplementation(new Function(
    "args", "return '/tmp/' + args.options.defaultPath;",
  ) as (...args: unknown[]) => unknown);
  const saved = await browser.tauri.mock("save_svg_file_command");
  await saved.mockResolvedValue(null);
  return async () => {
    await saved.update();
    return saved.mock.calls.map(([args]) => args as SavedFile);
  };
}

describe("the Corpus screen", () => {
  beforeEach(async () => {
    await browser.setWindowSize(1200, 800);
    await startApplication();
    await openProject();
    await buildAnalysis();
  });

  it("shows the numbers of the core for texts whose counts are known", async () => {
    await expect($(".corpus-hero h1")).toHaveText(project.name);
    await expect($(".corpus-subcorpora")).toBeDisplayed();
    await expect($$(".corpus-groups li")).toBeElementsArrayOfSize(2);
    await expect($$(".corpus-figure")).toBeElementsArrayOfSize(9);
    const measured = await browser.execute(() => Object.fromEntries(
      [...document.querySelectorAll(".corpus-part dl > div")]
        .map((row) => [row.querySelector("dt")!.textContent, row.querySelector("dd")!.textContent]),
    ));
    expect(measured).toMatchObject({
      Tokens: "2,000", "Median length": "180", "Shortest, longest": "100, 640", Types: "64",
      Hapaxes: String(knownAnswers.overview.lexicalSpectrum.hapaxCount), "Numeric-only types": "8",
    });
  });

  it("opens Search with the word of the map, of a list and of its own field", async () => {
    await view("corpus").click();
    await $(".corpus-query").setValue("the garden");
    await browser.keys("Enter");
    await expect($("#concordance-pane")).toBeDisplayed();
    await expect($("#concordance-query-input")).toHaveValue("the garden");

    await view("corpus").click();
    await $(".corpus-words .corpus-word").click();
    await expect($("#concordance-query-input")).toHaveValue("1950");

    // The word written on the map is a place on a drawing, not an element.
    await view("corpus").click();
    await focus(".corpus-map-canvas");
    await browser.keys("Enter");
    await $(".corpus-map .corpus-tip button").click();
    await expect($("#concordance-query-input")).toHaveValue("the");
    await expect(view("search")).toHaveAttribute("aria-current", "page");
  });

  it("filters the table with a bar and sorts it either way", async () => {
    const lengths = figure("lengths");
    await lengths.scrollIntoView();
    await lengths.$("svg.corpus-plot rect:nth-of-type(1)").click();
    await expect(lengths.$(".corpus-texts-filter span")).toHaveText("100 to 126 tokens, 2 texts");
    await expect(lengths.$$("tbody tr")).toBeElementsArrayOfSize(2);
    await lengths.$("button=Clear filter").click();
    await expect(lengths.$$("tbody tr")).toBeElementsArrayOfSize(8);
    await expect(lengths.$("tbody tr td")).toHaveText("year.txt");
    await lengths.$(".corpus-sort").click();
    await expect(lengths.$("tbody tr td")).toHaveText("first.txt");
  });

  it("opens a text from its row in the preview of Prepare, and returns to the same table", async () => {
    const lengths = figure("lengths");
    await lengths.scrollIntoView();
    await lengths.$("button=Texts").click();
    await lengths.$('[aria-label="Open drains.txt"]').click();
    await expect($("#prepare-workbench")).toBeDisplayed();
    await expect(view("prepare")).toHaveAttribute("aria-current", "page");
    await expect($("#processed-text .file-card-body")).toHaveText("Processed text of drains.txt");
    await expect($$("#file-list .source-row.selected")).toBeElementsArrayOfSize(1);
    await expect($("#file-list .source-row.selected .file-name")).toHaveText("drains.txt");
    await expect($('[data-target="processed-text"]')).toBeFocused();

    await view("corpus").click();
    await expect(lengths.$('[aria-label="Open drains.txt"]')).toBeDisplayedInViewport();
  });

  it("keeps a point open after a click, Enter or a change of view, until Escape", async () => {
    await focus('[data-figure="coverage"] svg.corpus-plot');
    await browser.keys("End");
    await browser.keys("Enter");
    await expect(tip("coverage")).toHaveText(expect.stringContaining("The 64 most frequent types"));
    await $('[data-figure="coverage"] [data-term]').click();
    await expect($(".corpus-method h2")).toBeDisplayed();
    await expect(tip("coverage")).toBeDisplayed();

    const place = () => browser.execute(() => document.querySelector("#corpus-view")!.scrollTop);
    const before = await place();
    await view("words").click();
    await view("corpus").click();
    expect(await place()).toBe(before);
    await expect(tip("coverage")).toBeDisplayed();
    await expect($(".corpus-method")).toBeDisplayed();

    await focus('[data-figure="coverage"] svg.corpus-plot');
    await browser.keys("Escape");
    await expect(tip("coverage")).not.toHaveElementClass("is-open");
    await expect($(".corpus-method")).toBeDisplayed();
    await browser.keys("Escape");
    await expect($(".corpus-method")).not.toBeDisplayed();
  });

  it("goes through the whole screen with Tab, showing where the focus is", async () => {
    const controls = await browser.execute(() => {
      const reached = Object.assign(window, { reached: [] as Array<{ name: string; shown: boolean }> }).reached;
      const screen = document.querySelector("#corpus-view")!;
      const name = (element: Element) => element.outerHTML.slice(0, 120);
      screen.addEventListener("focusin", ({ target }) => {
        const element = target as HTMLElement;
        const { outlineStyle, boxShadow, borderBottomColor } = getComputedStyle(element);
        const shown = element.matches(":focus-visible")
          && (outlineStyle !== "none" || boxShadow !== "none" || (element.matches("input") && borderBottomColor !== ""));
        reached.push({ name: name(element), shown });
      });
      document.querySelector<HTMLElement>("#theme-toggle")!.focus();
      return [...screen.querySelectorAll<HTMLElement>("a[href], button, input, [tabindex='0']")]
        .filter((element) => element.getClientRects().length > 0 && !element.matches(":disabled"))
        .map(name);
    });
    for (let pressed = 0; pressed < controls.length; pressed += 20) {
      await browser.keys(Array<string>(Math.min(20, controls.length - pressed)).fill("Tab"));
    }
    const reached = await browser.execute(() =>
      (window as unknown as { reached: Array<{ name: string; shown: boolean }> }).reached);
    // What a drawing says of its points changes while the focus is on it, never its place in the order.
    const start = (text: string) => text.slice(0, 60);
    expect(reached.map(({ name }) => start(name))).toEqual(controls.map(start));
    expect(reached.filter(({ shown }) => !shown)).toEqual([]);
  });

  it("saves every figure as a file that other programs can read", async () => {
    const saved = await catchSavedFiles();
    const titles = await browser.execute(() =>
      [...document.querySelectorAll(".corpus-figure h4")].map((title) => title.textContent!));
    const count = await browser.execute(() => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>("#corpus-view button")]
        .filter((button) => button.textContent === "Save SVG");
      buttons.forEach((button) => button.click());
      return buttons.length;
    });
    expect(count).toBe(10);
    await browser.waitUntil(async () => (await saved()).length === 10, { timeoutMsg: "ten files were not saved" });

    const files = await saved();
    const read = await browser.execute((contents) => contents.map((content) => {
      const file = new DOMParser().parseFromString(content, "image/svg+xml");
      const page = file.querySelector("rect");
      return {
        valid: file.querySelector("parsererror") === null,
        page: page?.style.fill || page?.getAttribute("fill"),
        text: [...file.querySelectorAll("text")].map((text) => text.textContent).join("\n"),
        marks: file.querySelectorAll("path, circle, rect, line").length,
      };
    }), files.map(({ content }) => content));
    files.forEach(({ path, content }, index) => {
      expect(path).toMatch(/^\/tmp\/[a-z0-9-]+\.svg$/);
      expect(content).not.toMatch(/var\(|Manrope|Newsreader|undefined|NaN/);
      expect(content).toMatch(/Arial|Georgia/);
      const { valid, page, text, marks } = read[index]!;
      expect({ path, valid }).toEqual({ path, valid: true });
      expect(page).toMatch(/^(rgb\(255, 255, 255\)|#fff(fff)?|white)$/);
      expect(marks).toBeGreaterThan(4);
      expect(text.length).toBeGreaterThan(40);
    });
    for (const title of titles) {
      const own = read.find(({ text }) => text.startsWith(title));
      expect({ title, saved: own !== undefined }).toEqual({ title, saved: true });
    }
    // The caption is written in the file as it is under the figure.
    const caption = (await figure("lorenz").$("figcaption").getText()).split(" ").slice(0, 4).join(" ");
    expect(read.some(({ text }) => text.includes(caption))).toBe(true);
  });

  it("gives the bands of DP and the types of the map against random placement", async () => {
    await focus('[data-figure="bands"] svg.corpus-plot');
    await expect(tip("bands")).toHaveText(expect.stringMatching(/Median DP \d\.\d\d\nMedian of random placement: \d\.\d\d/));
    await focus(".corpus-map-canvas");
    await expect($(".corpus-map .corpus-tip")).toHaveText(expect.stringMatching(/DP 0\.00\nRandom placement: 0\.07$/));
  });

  for (const fontSize of [12, 16, 20]) {
    it(`fits in the window at a text size of ${fontSize}, with its tables and a method open`, async () => {
      await startApplication(fontSize);
      await openProject();
      await buildAnalysis();
      await browser.execute(() => {
        for (const button of document.querySelectorAll<HTMLButtonElement>(".corpus-figure-buttons button")) {
          if (button.textContent === "Texts") button.click();
        }
        document.querySelector<HTMLButtonElement>("[data-figure=lorenz] [data-term]")!.click();
      });
      await expect($$(".corpus-texts tbody tr")).toBeElementsArrayOfSize(16);
      for (const width of [760, 1024, 1200, 1920]) {
        await browser.setViewport({ width, height: 800 });
        const overflow = await browser.execute(async () => {
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const screen = document.querySelector("#corpus-view")!;
          return Math.max(
            screen.scrollWidth - screen.clientWidth,
            document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
        });
        expect({ width, overflow }).toEqual({ width, overflow: 0 });
      }
    });
  }
});
