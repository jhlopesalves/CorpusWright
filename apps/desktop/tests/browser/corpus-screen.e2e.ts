import { expect } from "@wdio/globals";
import { knownAnswers, twelveAnswers } from "../known-corpus.js";
import { buildAnalysis, openProject, project, startApplication, twelve, view } from "./application.js";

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
    await expect($(".corpus-totals")).toHaveText("8 texts, 2,000 tokens, 64 types");
    await expect($("#status-bar")).toHaveText("Analysis built from processed text: 8 texts, 2,000 tokens, 64 types.");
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
    await expect($('[data-action="processed"]')).toBeFocused();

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
        title: file.querySelector("title")?.textContent,
        fonts: [...file.querySelectorAll<SVGTextElement>("text")].map(node => ({
          lexical: node.classList.contains("corpus-word"),
          family: (node.style.fontFamily || node.getAttribute("font-family") || "").replace(/["']/g, ""),
        })),
        page: page?.style.fill || page?.getAttribute("fill"),
        text: [...file.querySelectorAll("text")].map((text) => text.textContent).join("\n"),
        marks: file.querySelectorAll("path, circle, rect, line").length,
      };
    }), files.map(({ content }) => content));
    files.forEach(({ path, content }, index) => {
      expect(path).toMatch(/^\/tmp\/[a-z0-9-]+\.svg$/);
      // Corpus words retain the chosen face, but axes and other figure text stay portable.
      expect(content).not.toMatch(/var\(|Manrope|undefined|NaN/);
      const map = read[index]!.title === "Types with ten or more occurrences, by frequency and DP";
      const lexicalFonts = read[index]!.fonts.filter(({ lexical, family }) =>
        lexical || (map && family.includes("Newsreader")));
      if (map || read[index]!.text.startsWith("Rank and frequency")) {
        expect(lexicalFonts.length).toBeGreaterThan(0);
      }
      for (const { family } of lexicalFonts) {
        expect(family).toBe("Newsreader, Charis SIL, Georgia, serif");
      }
      for (const font of read[index]!.fonts.filter(font => !lexicalFonts.includes(font))) {
        expect(font.family).not.toMatch(/Newsreader/);
      }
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
    it(`fits in the window at a text size of ${fontSize}, with its tables, a method and the fitted curve`, async () => {
      await startApplication(fontSize);
      await openProject(project.name, twelve);
      await buildAnalysis(true, twelve);
      await browser.execute(() => {
        for (const button of document.querySelectorAll<HTMLButtonElement>(".corpus-figure-buttons button")) {
          if (button.textContent === "Texts") button.click();
        }
        document.querySelector<HTMLInputElement>("[data-figure=growth] input")!.click();
        document.querySelector<HTMLButtonElement>("[data-figure=growth] [data-term]")!.click();
      });
      await expect($$(".corpus-texts tbody tr")).toBeElementsArrayOfSize(24);
      for (const theme of ["wright-light", "wright-dark", "high-contrast-light", "high-contrast-dark"]) {
        await browser.execute((name) => { document.documentElement.dataset.theme = name; }, theme);
        for (const width of [760, 1024, 1200, 1920]) {
          await browser.setViewport({ width, height: 800 });
          const outside = await browser.execute(async () => {
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const screen = document.querySelector("#corpus-view")!;
            const overflow = Math.max(
              screen.scrollWidth - screen.clientWidth,
              document.documentElement.scrollWidth - document.documentElement.clientWidth,
            );
            // Nothing written in the figure of growth or of the bands leaves its drawing.
            const written = [...document.querySelectorAll("[data-figure=growth] svg text, [data-figure=bands] svg text")]
              .filter((text) => {
                const [box, plot] = [text.getBoundingClientRect(), text.closest("svg")!.getBoundingClientRect()];
                return box.left < plot.left - 1 || box.right > plot.right + 1;
              }).map((text) => text.textContent);
            return { overflow, written };
          });
          expect({ theme, width, ...outside }).toEqual({ theme, width, overflow: 0, written: [] });
        }
      }
    });
  }
});

describe("the Corpus screen for ten texts or more", () => {
  const { vocabularyGrowth: growth, totalTypes, totalTokens } = twelveAnswers.overview;
  const growthPlot = '[data-figure="growth"] svg.corpus-plot';

  beforeEach(async () => {
    await browser.setWindowSize(1200, 800);
    await startApplication();
    await openProject(project.name, twelve);
    await buildAnalysis(true, twelve);
  });

  it("draws the fitted curve with its switch, by pointer and by keyboard", async () => {
    const caption = figure("growth").$("figcaption");
    const fitted = figure("growth").$(".corpus-fit");
    await expect($("#status-bar")).toHaveText("Analysis built from processed text: 12 texts, 3,040 tokens, 76 types.");
    await expect(fitted).not.toBeExisting();
    await figure("growth").$("label=Fitted curve").click();
    await expect(fitted).toBeExisting();
    const atEnd = Math.round(growth.heapsK! * totalTokens ** growth.heapsBeta!);
    await expect(caption).toHaveText(expect.stringContaining(
      `Dashed line: fitted curve, with ${atEnd} types at the end of the corpus, against ${totalTypes} observed.`));
    await focus('[data-figure="growth"] input');
    await browser.keys("Space");
    await expect(fitted).not.toBeExisting();
    await expect(caption).not.toHaveText(expect.stringContaining("Dashed line"));
    await browser.keys("Space");
    await expect(fitted).toBeExisting();
  });

  it("reads the points of both curves of growth", async () => {
    await focus(growthPlot);
    await expect(tip("growth")).toHaveText("Mean of all orders\n29 types in 1 text\n253 tokens");
    await browser.keys("End");
    await expect(tip("growth")).toHaveText("Mean of all orders\n76 types in 12 texts\n3,040 tokens");
    await browser.keys("ArrowDown");
    await expect(tip("growth")).toHaveText("Order of the files\n76 types in the first\n3,040 tokens");

    const pointAt = async (curve: string, at: number) => {
      const [x, y] = await browser.execute((plot, selector, index) => {
        const svg = document.querySelector<SVGSVGElement>(plot)!;
        svg.blur();
        svg.scrollIntoView({ block: "center" });
        const [across, down] = svg.querySelector(selector)!.getAttribute("d")!.split(/[ML]/)[index + 1]!.split(" ").map(Number);
        const box = svg.getBoundingClientRect();
        return [Math.round(across! - box.width / 2), Math.round(down! - box.height / 2)];
      }, growthPlot, curve, at);
      await $(growthPlot).moveTo({ xOffset: x!, yOffset: y! });
    };
    await pointAt(".corpus-curve:not(.is-thin)", 5);
    await expect(tip("growth")).toHaveText(expect.stringMatching(/^Mean of all orders\n\d+ types in 6 texts\n1,520 tokens$/));
    const middle = growth.points.findIndex(({ tokens }) => tokens === 1024);
    await pointAt(".corpus-curve.is-thin", middle);
    await expect(tip("growth")).toHaveText(`Order of the files\n${growth.points[middle]!.types} types in the first\n1,024 tokens`);
  });

  it("saves the lines of the map, the marks of the bands and the fitted curve", async () => {
    await figure("growth").$("label=Fitted curve").click();
    const saved = await catchSavedFiles();
    await browser.execute(() => {
      for (const id of ["map", "bands", "growth"]) {
        [...document.querySelectorAll<HTMLButtonElement>(`[data-figure="${id}"] button`)]
          .find((button) => button.textContent === "Save SVG")!.click();
      }
    });
    await browser.waitUntil(async () => (await saved()).length === 3, { timeoutMsg: "three files were not saved" });
    const files = await browser.execute((contents) => contents.map((content) => {
      const file = new DOMParser().parseFromString(content, "image/svg+xml");
      const drawn = (mark: Element, name: string) => (mark as SVGElement).style.getPropertyValue(name) || mark.getAttribute(name);
      return {
        text: [...file.querySelectorAll("text")].map((text) => text.textContent).join(" "),
        dashed: [...file.querySelectorAll("path")].map((path) => !["none", null].includes(drawn(path, "stroke-dasharray"))),
        upright: [...file.querySelectorAll("line")].filter((line) =>
          line.getAttribute("x1") === line.getAttribute("x2") && Number(line.getAttribute("y2")) - Number(line.getAttribute("y1")) === 22).length,
      };
    }), (await saved()).map(({ content }) => content));
    const [map, bands, curves] = files;
    expect(map!.dashed).toEqual([false, false, false, true]);
    expect(map!.text).toContain("Lowest possible DP");
    expect(map!.text).toContain("Random placement");
    expect(map!.text).toContain("Dashed line: mean DP when the occurrences are placed at random among the tokens.");
    expect(bands!.upright).toBeGreaterThan(0);
    expect(bands!.text).toContain("Vertical mark: median for random placement.");
    expect(curves!.dashed).toEqual([false, false, true]);
    expect(curves!.text).toContain(`against ${totalTypes} observed.`);
  });

  it("shows the lines of the map in every theme", async () => {
    for (const theme of ["wright-light", "wright-dark", "high-contrast-light", "high-contrast-dark"]) {
      const seen = await browser.execute(async (name) => {
        document.documentElement.dataset.theme = name;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const canvas = document.querySelector<HTMLCanvasElement>(".corpus-map-canvas")!;
        const { width, height } = canvas;
        const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
        const luminance = (at: number): number => [0.2126, 0.7152, 0.0722].reduce((sum, weight, channel) => {
          const value = data[at + channel]! / 255 * data[at + 3]! / 255;
          return sum + weight * (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
        }, 0);
        // The canvas is transparent over a field that is nearly black. A line is a mark that contrasts with it.
        const columns = Array.from({ length: 40 }, (_, step) => Math.round(width * (0.6 + step * 0.0085)));
        return columns.filter((x) => Array.from({ length: height }, (_, y) => (y * width + x) * 4)
          .some((at) => (luminance(at) + 0.05) / (0.013 + 0.05) >= 4.5)).length;
      }, theme);
      expect({ theme, seen }).toEqual({ theme, seen: 40 });
    }
  });
});
