import { expect } from "@wdio/globals";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { knownTexts } from "../known-texts.js";
import { openProject, project, startApplication, view } from "./application.js";

const field = (name: string) => $(`#preparation [data-field="${name}"]`);
const tab = (name: string) => $(`#prep-tab-${name}`);

async function capture(name: string) {
  const directory = process.env.CW_PREPARE_SCREENSHOTS;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await browser.saveScreenshot(path.join(directory, `${name}.png`));
}

describe("the Prepare screen", () => {
  beforeEach(async () => {
    await browser.setWindowSize(1200, 800);
    await startApplication();
    await openProject();
  });

  it("applies a repeated line to every place, using the returned digest for the next edit", async () => {
    const paths = knownTexts.map(text => `${project.rootPath}/${text.path}`);
    const scan = await browser.tauri.mock("scan_repeated_passages_command");
    await scan.mockResolvedValue({ texts: paths, passages: [], lines: [{
      kind: "notice", reason: "legal_vocabulary", place: "start", line: "Copyright notice",
      words: 6, forms: 1, occurrences: 3, texts: 3,
      places: [0, 1, 2].map(text => ({ text, start: 0, end: 0 })),
    }] });
    const write = await browser.tauri.mock("replace_prepare_exclusions_command");
    await write.mockImplementation(new Function("args", `return {
      set: { version: 1, entries: [] }, digest: args.cleaningConfig.prepare_exclusions_digest ? 'next' : 'first',
      applied: args.exclusions, speakerLabels: [], textsNotApplied: 0,
    };`) as (...args: unknown[]) => unknown);
    await tab("repeated").click();
    await field("minimum").setValue("2");
    await expect(field("line:0")).toBeDisplayed();
    await expect(field("line:0")).not.toBeChecked();
    await field("line:0").click();
    await browser.waitUntil(async () => { await write.update(); return write.mock.calls.length === 1; });
    expect(write.mock.calls[0][0].exclusions).toEqual(paths.slice(0, 3).map(sourcePath => ({ sourcePath, ranges: [{ start: 0, end: 0 }] })));
    await expect(field("line:0")).toBeChecked();
    await field("line:0").click();
    await browser.waitUntil(async () => { await write.update(); return write.mock.calls.length === 2; });
    expect(write.mock.calls[1][0].cleaningConfig.prepare_exclusions_digest).toBe("first");
    expect(write.mock.calls[1][0].exclusions).toEqual(paths.slice(0, 3).map(sourcePath => ({ sourcePath, ranges: [] })));
    await expect(field("line:0")).not.toBeChecked();
    await field("query").setValue("not present");
    await expect(field("line:0")).not.toExist();
    await field("query").setValue("Copyright");
    await expect(field("line:0")).toBeDisplayed();
  });

  it("shows the tools of the current tab only, on the line of the tabs", async () => {
    for (const [name, settings] of [["texts", false], ["repeated", false], ["cleaning", true], ["speakers", false]] as const) {
      await tab(name).click();
      await expect($$('#preparation [data-action="load"], #preparation [data-action="save"]')).toBeElementsArrayOfSize(settings ? 2 : 0);
      const tops = await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#preparation .prep-tabs > *")].map(part => {
        const box = part.getBoundingClientRect();
        return [box.top + box.height / 2, box.height];
      }));
      expect(Math.abs(tops[0][0] - tops[1][0])).toBeLessThan(3);
      expect(tops[1][1]).toBeLessThan(50);
    }
  });

  it("selects a range, a subcorpus and all the texts with the keyboard", async () => {
    await tab("texts").click();
    const boxes = $$('#file-list [data-field^="tick:"]');
    const chosen = () => browser.execute(() => [...document.querySelectorAll<HTMLInputElement>('#file-list input[type="checkbox"]')]
      .map(box => box.indeterminate ? "some" : box.checked ? "all" : "none"));
    const total = await boxes.length;
    await browser.execute(() => document.querySelector<HTMLElement>('#file-list [data-field^="tick:"]')!.focus());
    await browser.keys(" ");
    // Between two boxes, Tab stops at the button that opens the text.
    await browser.keys("Tab"); await browser.keys("Tab"); await browser.keys("Tab"); await browser.keys("Tab");
    await browser.keys(["Shift", " "]);
    expect((await chosen()).filter(state => state === "all")).toHaveLength(3);
    expect((await chosen()).slice(0, 2)).toEqual(["some", "some"]);
    await expect($("#preparation .prep-tools span")).toHaveText("3 texts selected");
    await browser.execute(() => document.querySelector<HTMLElement>('#file-list [data-field="all"]')!.focus());
    await browser.keys(" ");
    expect(new Set(await chosen())).toEqual(new Set(["all"]));
    await expect($("#preparation .prep-tools span")).toHaveText(`${total} texts selected`);
    await expect($('#file-list [data-field="all"]')).toBeFocused();
    await browser.keys(" ");
    expect(new Set(await chosen())).toEqual(new Set(["none"]));
  });

  it("keeps the chosen text and filters, supports keyboard tabs, and opens the reader on narrow windows", async () => {
    await field("filter").setValue("drains");
    await expect($$("#preparation .prep-source")).toBeElementsArrayOfSize(1);
    await $("#preparation .prep-source button").click();
    await expect($(".prep-reader h2")).toHaveText("drains.txt");
    await $("#preparation [data-action=processed]").click();
    await expect($("#processed-text .file-card-body")).toHaveText("Processed text of drains.txt");
    await view("corpus").click();
    await view("prepare").click();
    await expect(field("filter")).toHaveValue("drains");
    await expect($(".prep-reader h2")).toHaveText("drains.txt");
    await tab("texts").click();
    await browser.keys("ArrowRight");
    await expect(tab("repeated")).toBeFocused();
    await expect(tab("repeated")).toHaveAttribute("aria-selected", "true");
    await browser.keys("End");
    await expect(tab("speakers")).toBeFocused();
    await expect(tab("speakers")).toHaveAttribute("aria-selected", "true");
    await browser.keys("Home");
    await expect(tab("files")).toBeFocused();
    await expect(tab("files")).toHaveAttribute("aria-selected", "true");
    await expect($(".files-batches")).toBeDisplayed();
    await browser.keys("ArrowRight");
    await expect(tab("texts")).toBeFocused();
    await expect(tab("texts")).toHaveAttribute("aria-selected", "true");
    await browser.setViewport({ width: 760, height: 800 });
    await expect($(".prep-reader.open")).toBeDisplayed();
    await $("#preparation [data-action=close]").click();
    await expect($(".prep-reader")).not.toBeDisplayed();
    await $("#preparation .prep-source button").click();
    await expect($(".prep-reader.open")).toBeDisplayed();
  });

  for (const size of [12, 16, 20]) {
    it(`has no horizontal overflow in any Prepare tab at text size ${size}`, async () => {
      await startApplication(size);
      await openProject();
      for (const width of [760, 1024, 1200, 1920]) {
        await browser.setViewport({ width, height: 800 });
        if (width < 1000 && await $(".prep-reader.open").isDisplayed()) await $("#preparation [data-action=close]").click();
        for (const name of ["texts", "repeated", "cleaning", "speakers"]) {
          await tab(name).click();
          const overflow = await browser.execute(() => {
            const panels = [...document.querySelectorAll<HTMLElement>("#preparation, #preparation #file-list, .prep-reader")];
            return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth,
              ...panels.filter(panel => panel.clientWidth > 0).map(panel => panel.scrollWidth - panel.clientWidth));
          });
          expect({ size, width, name, overflow }).toEqual({ size, width, name, overflow: 0 });
          if (size === 16 && (width === 760 || width === 1200 || width === 1920)) await capture(`garden-${name}-${width}`);
        }
      }
    });
  }
});
