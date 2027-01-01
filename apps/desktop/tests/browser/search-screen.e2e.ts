import { expect } from "@wdio/globals";
import type { ConcordanceResult } from "../../src/generated/ConcordanceResult.js";
import type { ConcordanceRow } from "../../src/generated/ConcordanceRow.js";
import { buildAnalysis, openProject, pageFunction, panes, project, startApplication, twelve, view } from "./application.js";

const screen = () => $(panes.search);
const tab = (name: string) => screen().$(".view-tabs").$(`button=${name}`);
const query = () => $(".search-view .ask-query");
const answer = () => $(".search-view .ask-answer");
const list = () => $(".lines-list");
const line = (index: number) => $(`.lines-list [data-line="${index}"]`);
const reader = () => $(".search-reader");
const focused = () => browser.execute(() => {
  const element = document.activeElement!;
  return element.classList.contains("lines-list") ? "lines" : element.textContent || element.getAttribute("aria-label") || element.tagName;
});
const ask = async (text: string) => {
  await query().click();
  await browser.keys(["Control", "a"]);
  await browser.keys(text);
  await browser.keys("Enter");
};

async function openSearch(fontSize = 16): Promise<void> {
  await startApplication(fontSize);
  await openProject(project.name, twelve);
  await buildAnalysis(true, twelve);
  await view("search").click();
  await expect(query()).toBeDisplayed();
}

describe("the Search screen", () => {
  before(async () => {
    await browser.setWindowSize(1200, 800);
    await openSearch();
  });

  it("is used with the keyboard alone, from the field to the text beside a line", async () => {
    await browser.keys("/");
    await expect(query()).toBeFocused();
    await browser.keys("gard");
    await expect($(".search-suggestions [role=option]")).toHaveText(expect.stringContaining("garden"));
    await browser.keys("ArrowDown");
    await browser.keys("Enter");
    await expect(query()).toHaveValue("garden");
    await expect(answer()).toHaveText(expect.stringMatching(/^\d+ occurrences in \d+ of 12 texts\./));
    await expect(line(0)).toBeDisplayed();
    await browser.keys("ArrowDown");
    await expect(line(0)).toHaveAttribute("aria-selected", "true");
    await expect(reader()).toBeDisplayed();
    await browser.keys("j");
    await expect(line(1)).toHaveAttribute("aria-selected", "true");
    await browser.keys("k");
    await expect(line(0)).toHaveAttribute("aria-selected", "true");
    await browser.keys("Escape");
    await expect(reader()).not.toBeDisplayed();

    await browser.execute(() => document.querySelector<HTMLElement>(".search-view .view-tabs [aria-selected=true]")!.focus());
    await browser.keys("ArrowRight");
    expect(await focused()).toBe("Collocates");
    await expect($(".collocates-rows .collocate")).toBeDisplayed();
    await browser.execute(() => document.querySelector<HTMLElement>(".collocates-rows .collocate")!.focus());
    await browser.keys("Enter");
    await expect($(".collocate-card")).toBeDisplayed();
    await browser.keys("Escape");
    await expect($(".collocates-list")).toBeDisplayed();
    expect(await browser.execute(() => document.activeElement!.className)).toContain("collocate");
  });

  it("follows the text size and leaves the keys of Settings alone, with the panel beside the lines", async () => {
    await ask("garden");
    await screen().$(".view-tabs").$("button=Concordance").click();
    await expect(line(0)).toBeDisplayed();
    await $("#settings-button").click();
    await line(0).click();
    await expect(line(0)).toHaveAttribute("aria-selected", "true");
    const setSize = (size: number) => browser.execute((value) => {
      const slider = document.querySelector<HTMLInputElement>("#settings-size")!;
      slider.value = String(value);
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    }, size);
    for (const size of [20, 12, 16]) {
      await setSize(size);
      await browser.waitUntil(() => browser.execute((height) => {
        const [first, second] = [0, 1].map((index) => document.querySelector(`.lines-list [data-line="${index}"]`)!.getBoundingClientRect());
        return Math.abs(second.top - first.top - height) < 0.5 && Math.abs(first.height - height) < 0.5;
      }, 2 * size), { timeoutMsg: `the lines did not follow a text size of ${size}` });
    }
    await browser.execute(() => document.querySelector<HTMLElement>("#settings-appearance")!.focus());
    await browser.keys("ArrowDown");
    await expect(line(0)).toHaveAttribute("aria-selected", "true");
    await browser.keys("Escape");
    await expect($("#settings")).not.toBeDisplayed();
    await expect(reader()).toBeDisplayed();
    await browser.keys("Escape");
    await expect(reader()).not.toBeDisplayed();
  });

  it("goes to its field with / from any other view", async () => {
    for (const name of ["prepare", "corpus", "words"] as const) {
      await view(name).click();
      await browser.keys("/");
      await expect(view("search")).toHaveAttribute("aria-current", "page");
      await expect(query()).toBeFocused();
    }
    await view("words").click();
    await $(".words-view .ask-query").click();
    await browser.keys("/");
    await expect(view("words")).toHaveAttribute("aria-current", "page");
    await browser.keys("Backspace");
    await view("search").click();
  });

  it("follows the texts chosen in the bar and on its strip", async () => {
    await ask("the");
    await tab("Concordance").click();
    await $(".search-part[aria-label^=Letters]").click();
    await expect($("#scope-button")).toHaveText("Letters");
    await expect(answer()).toHaveText(expect.stringContaining("in 6 of 6 texts."));
    await expect($(".search-part[aria-pressed=true]")).toHaveText(expect.stringContaining("Letters"));
    await view("words").click();
    await expect($(".words-view .ask-answer")).toHaveText(expect.stringContaining("in Letters."));
    await view("search").click();
    await $("#scope-button").click();
    await $("#scope-menu").$("button*=Whole corpus").click();
    await expect(answer()).toHaveText(expect.stringContaining("of 12 texts."));
  });

  it("reaches the last of several hundred thousand lines, with few of them in the document", async () => {
    const total = 400_000;
    const row = {
      documentIndex: 0, sourcePath: "", displayName: "roads.txt", tokenIndex: 0, nodeTokenLength: 1, node: "the",
      leftContext: ["before"], leftText: "", rightContext: ["after"], rightText: " after",
    } satisfies Partial<ConcordanceRow>;
    const many = await browser.tauri.mock("search_concordance_command");
    await many.mockImplementation(pageFunction(`
      const { offset, limit } = args.query;
      const rows = Array.from({ length: Math.max(0, Math.min(limit, ${total} - offset)) }, (_, at) =>
        ({ ...${JSON.stringify(row)}, tokenIndex: offset + at, leftText: "line " + (offset + at) + " " }));
      return { ...args.query, ...${JSON.stringify({
        totalHits: total, documentsWithHits: 12, selectedDocumentsTotal: 12, selectedTokensTotal: 9_000_000, dp: 0.1, randomDp: 0.04,
      } satisfies Partial<ConcordanceResult>)}, rows };`));
    await browser.setViewport({ width: 1200, height: 800 });
    await ask("The");
    await expect(answer()).toHaveText(expect.stringContaining("400,000 occurrences"));
    const go = (share: number) => browser.execute((to) => {
      const lines = document.querySelector(".lines-list")!;
      lines.scrollTop = to * (lines.scrollHeight - lines.clientHeight);
    }, share);
    for (const share of [0.2, 0.7, 0.4]) await go(share);
    await go(1);
    await expect(line(total - 1)).toHaveText(expect.stringContaining(`line ${total - 1} `));
    await expect(line(total - 1)).toBeDisplayed({ withinViewport: true });
    await expect(line(total - 1)).toHaveAttribute("aria-posinset", String(total));
    expect(await browser.execute(() => {
      const box = document.querySelector(".lines-list")!.getBoundingClientRect();
      return [...document.querySelectorAll(".line")].at(-1)!.getBoundingClientRect().bottom - box.bottom;
    })).toBeCloseTo(0, 0);
    expect(await $$(".line").length).toBeLessThan(80);
    await line(total - 1).click();
    await expect(line(total - 1)).toHaveAttribute("aria-selected", "true");
    await browser.keys("ArrowUp");
    await expect(line(total - 2)).toHaveAttribute("aria-selected", "true");
    // Between the two ends every line has its own place.
    await go(0.5);
    const places = await browser.waitUntil(async () => {
      const seen = await browser.execute(() => {
        const box = document.querySelector(".lines-list")!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>(".line")]
          .map((each) => ({ line: Number(each.dataset.line), top: each.getBoundingClientRect().top - box.top, read: each.textContent }))
          .filter(({ top }) => top >= 0 && top < box.height);
      });
      return seen.length > 5 && seen.every(({ line: at, read }) => read!.includes(`line ${at} `)) && seen;
    });
    const step = places[1]!.top - places[0]!.top;
    expect(places.map(({ line: at }) => at - places[0]!.line)).toEqual(places.map((_, at) => at));
    expect(places.every(({ top }, at) => Math.abs(top - places[0]!.top - at * step) < 1)).toBe(true);
  });

  it("saves the three figures through the same exporter as the Corpus screen", async () => {
    await openSearch();
    await ask("garden");
    const dialog = await browser.tauri.mock("plugin:dialog|save");
    await dialog.mockImplementation(pageFunction("return '/tmp/' + args.options.defaultPath;"));
    const write = await browser.tauri.mock("save_svg_file_command");
    await write.mockResolvedValue(null);
    const saved: Array<{ path: string; content: string }> = [];
    const save = async (label: string) => {
      await $(`aria/${label}`).click();
      await browser.waitUntil(async () => {
        await write.update();
        return write.mock.calls.length > saved.length;
      });
      saved.push(write.mock.calls.at(-1)![0] as { path: string; content: string });
    };
    await save("Save SVG: positions in the corpus");
    await tab("Collocates").click();
    await save("Save SVG: collocates");
    await tab("Dispersion").click();
    await save("Save SVG: dispersion");
    expect(saved.map(({ path }) => path)).toEqual([
      "/tmp/positions-of-garden-in-corpus-order.svg", "/tmp/collocates-of-garden.svg", "/tmp/dispersion-of-garden.svg",
    ]);
    for (const [at, title] of ["Positions of “garden” in corpus order", "Collocates of “garden”", "Dispersion of “garden”"].entries()) {
      const file = await browser.execute((source) => {
        const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
        return { root: parsed.documentElement.localName, text: parsed.documentElement.textContent, error: Boolean(parsed.querySelector("parsererror")) };
      }, saved[at]!.content);
      expect(file).toEqual({ root: "svg", text: expect.stringContaining(title), error: false });
      expect(saved[at]!.content).not.toContain("var(");
    }
  });

  for (const fontSize of [12, 16, 20]) {
    it(`fits in the window at a text size of ${fontSize}, with each tab, the text beside a line and a collocate`, async () => {
      await openSearch(fontSize);
      await ask("garden");
      const outside = () => browser.execute(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const past = (element: Element | null) => element ? element.scrollWidth - element.clientWidth : 0;
        const seen = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((each) => each.getClientRects().length > 0);
        const overlap = (selector: string) => seen(selector).some((parent) => {
          const boxes = [...parent.children].map((each) => each.getBoundingClientRect()).filter(({ width, height }) => width > 0 && height > 0);
          return boxes.some((box, at) => boxes.slice(0, at).some((other) =>
            box.left < other.right - 1 && other.left < box.right - 1 && box.top < other.bottom - 1 && other.top < box.bottom - 1));
        });
        return {
          overflow: Math.max(past(document.documentElement), past(document.querySelector("#search-view")), past(document.querySelector(".frame-bar-content")),
            ...seen(".lines-list, .search-reader, .search-collocates, .search-dispersion").map(past)),
          overlap: [".search-ask", ".view-tabs", ".view-tools", ".lines-order", ".line", ".search-lines", ".collocates-body", ".collocate"].filter(overlap),
          cut: seen(".search-view button, .search-view label").filter((each) =>
            !each.matches(".line, .collocate, .search-part, .collocate-line") && each.scrollWidth > each.clientWidth + 1 && getComputedStyle(each).overflowX !== "visible")
            .map((each) => each.textContent),
        };
      });
      const fits = { overflow: 0, overlap: [], cut: [] };
      for (const width of [760, 1024, 1200, 1920]) {
        await browser.setViewport({ width, height: 800 });
        await tab("Concordance").click();
        expect({ width, at: "lines", ...await outside() }).toEqual({ width, at: "lines", ...fits });
        await line(0).click();
        await expect(reader()).toBeDisplayed();
        expect({ width, at: "text", ...await outside() }).toEqual({ width, at: "text", ...fits });
        await $("aria/Close the text").click();
        await tab("Collocates").click();
        await $(".collocates-rows .collocate").waitForExist();
        expect({ width, at: "collocates", ...await outside() }).toEqual({ width, at: "collocates", ...fits });
        await $(".collocates-rows .collocate").click();
        await $(".collocate-line").waitForExist();
        expect({ width, at: "collocate", ...await outside() }).toEqual({ width, at: "collocate", ...fits });
        await browser.keys("Escape");
        await tab("Dispersion").click();
        for (const form of ["Table", "Figure"]) {
          await screen().$(`button=${form}`).click();
          expect({ width, at: form, ...await outside() }).toEqual({ width, at: form, ...fits });
        }
      }
    });
  }
});
