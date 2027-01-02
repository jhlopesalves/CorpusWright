import { expect } from "@wdio/globals";
import { answerPlainly, buildAnalysis, eight, openProject, pageFunction, panes, project, startApplication, twelve, view } from "./application.js";

const words = () => $(panes.words);
const tab = (name: string) => words().$(`button=${name}`);
const rows = () => $$(".words-table tr[data-word]");
const cell = (word: string, at: number) => $(`tr[data-word="${word}"] > td:nth-child(${at})`);
const scope = () => $("#scope-button");
const chooseScope = async (name: string) => {
  await scope().click();
  await $("#scope-menu").$(`button*=${name}`).click();
};
const focused = () => browser.execute(() => document.activeElement?.textContent ?? "");

const annotated = {
  ...twelve, answers: { ...twelve.answers, overview: { ...twelve.answers.overview, annotationAvailable: true } },
};
/** Write over what the field has. */
const write = async (text: string) => {
  await $(".ask-query").click();
  await browser.keys(["Control", "a"]);
  await browser.keys(text === "" ? "Delete" : text);
};

async function openWords(fontSize = 16): Promise<void> {
  await startApplication(fontSize);
  await openProject(project.name, annotated);
  await buildAnalysis(true, annotated);
  await view("words").click();
  await expect(rows()).toBeElementsArrayOfSize({ gte: 20 });
}

describe("the Words screen", () => {
  before(async () => {
    await browser.setWindowSize(1200, 800);
    await openWords();
  });

  it("shows the types with their numbers, and the head stays in view", async () => {
    await expect($(".ask-answer")).toHaveText(expect.stringMatching(/^\d+ alphabetic types\.$/));
    await expect(cell("the", 2)).toHaveText("304");
    await expect(cell("the", 3)).toHaveText("12 of 12");
    await browser.execute((selector) => { document.querySelector(selector)!.scrollTop = 600; }, panes.words);
    const top = await browser.execute((selector) => {
      const pane = document.querySelector(selector)!.getBoundingClientRect();
      return Math.round(document.querySelector(".words-table th")!.getBoundingClientRect().top - pane.top);
    }, panes.words);
    expect(top).toBe(0);
    await browser.execute((selector) => { document.querySelector(selector)!.scrollTop = 0; }, panes.words);
  });

  it("is used from the field to an open row with the keyboard alone", async () => {
    await $(".ask-query").click();
    await browser.keys("gar");
    await expect(rows()).toBeElementsArrayOfSize(1);
    for (const control of ["Aa", "Types"]) {
      await browser.keys("Tab");
      expect(await focused()).toBe(control);
    }
    await browser.keys(["ArrowRight"]);
    await browser.keys(["ArrowRight"]);
    expect(await focused()).toBe("Stems");
    await expect($(".ask-answer small")).toHaveText("Snowball algorithm, English.");
    await browser.execute(() => document.querySelector<HTMLElement>("tr[data-word] button")!.focus());
    await browser.keys("Enter");
    await expect($(".words-detail h3")).toHaveText(expect.stringContaining("Forms"));
    expect(await focused()).toBe("garden");
    await browser.keys("Tab");
    expect(await focused()).toMatch(/^garden\d+$/);
    await browser.keys("Enter");
    await expect(view("search")).toHaveAttribute("aria-current", "page");
    await view("words").click();
    await expect($(".words-detail")).toBeDisplayed();
    await tab("Types").click();
    await write("");
    await expect(rows()).toBeElementsArrayOfSize({ gte: 20 });
  });

  it("describes the texts that are chosen in the bar, on the Corpus screen or in the dialogue", async () => {
    await chooseScope("Letters");
    await expect(scope()).toHaveText("Letters");
    await expect($(".ask-answer")).toHaveText(expect.stringContaining("in Letters."));
    await expect(cell("dear", 3)).toHaveText("6 of 6");
    await view("corpus").click();
    await expect($('.corpus-group[aria-pressed="true"] b')).toHaveText("Letters");
    await $(".corpus-group[aria-pressed=true]").click();
    await expect(scope()).toHaveText("Whole corpus");
    await $(".corpus-groups").$("button*=Reports").click();
    await expect(scope()).toHaveText("Reports");
    await view("words").click();
    await expect($(".ask-answer")).toHaveText(expect.stringContaining("in Reports."));

    await chooseScope("Selected texts");
    const dialogue = $(".texts-dialogue");
    await expect(dialogue).toBeDisplayed();
    await expect($(".texts-filter")).toBeFocused();
    await browser.keys("roads");
    await dialogue.$("button=Clear selection").click();
    await expect(dialogue.$("footer p")).toHaveText(expect.stringMatching(/^5 of 12 texts, /));
    await browser.keys("Escape");
    await expect(dialogue).not.toBeDisplayed();
    await expect(scope()).toHaveText("Reports");
    await chooseScope("Selected texts");
    await dialogue.$("label*=roads.txt").click();
    await dialogue.$("button=Apply").click();
    await expect(scope()).toHaveText("5 texts");
    await expect($(".ask-answer")).toHaveText(expect.stringContaining("in 5 texts."));
    await chooseScope("Whole corpus");
  });

  it("annotates the corpus, and goes on listing the types meanwhile", async () => {
    await startApplication();
    await openProject();
    await answerPlainly(eight.texts, false);
    await buildAnalysis();
    await view("words").click();
    await tab("Lemmas").click();
    await expect($("h2=Corpus not annotated")).toBeDisplayed();
    const annotate = await browser.tauri.mock("build_annotation_cache_command");
    await annotate.mockImplementation(pageFunction(
      "return new Promise((resolve, reject) => { window.annotationOutcome = { resolve, reject }; });"));
    const cancelled = await browser.tauri.mock("cancel_annotation_cache_build_command");
    await cancelled.mockImplementation(pageFunction('window.annotationOutcome.reject({ type: "cancelled" });'));
    await $("button=Annotate corpus").click();
    await expect($("h2=Annotating")).toBeDisplayed();
    await tab("Types").click();
    await expect(rows()).toBeElementsArrayOfSize({ gte: 20 });
    await tab("Lemmas").click();
    await words().$("button=Cancel").click();
    await expect($("h2=Annotation cancelled")).toBeDisplayed();

    await $("button=Annotate corpus").click();
    await answerPlainly(eight.texts);
    const built = await browser.tauri.mock("compute_corpus_overview_command");
    await built.mockResolvedValue({ ...eight.answers.overview, annotationAvailable: true });
    await browser.execute(() => (window as unknown as { annotationOutcome: { resolve(value: unknown): void } }).annotationOutcome.resolve({
      documentsAnnotated: 8, totalAnnotatedTermCountRows: 1, languagesUsed: ["en"], cacheRoot: "", reusedExisting: false, cacheWritten: true,
    }));
    await expect($(".ask-answer small")).toHaveText("Automatic annotation: UDPipe, English EWT model. Each lemma is counted by part of speech. A contraction counts once in each of its parts.");
    await expect(rows()).toBeElementsArrayOfSize({ gte: 20 });
  });

  it("says which language the annotator has no model for", async () => {
    await startApplication();
    await openProject();
    await answerPlainly(eight.texts, false);
    await buildAnalysis();
    await view("words").click();
    await tab("Lemmas").click();
    const annotate = await browser.tauri.mock("build_annotation_cache_command");
    await annotate.mockRejectedValue({ type: "unsupportedLanguages", languages: ["de"] });
    await $("button=Annotate corpus").click();
    await expect($("h2=No annotation model")).toBeDisplayed();
    await expect($("p=The annotator has no model for German.")).toBeDisplayed();
  });

  for (const fontSize of [12, 16, 20]) {
    it(`keeps DP and random DP clear of subcorpus bars at a text size of ${fontSize}`, async () => {
      await openWords(fontSize);
      await tab("Lemmas").click();
      await expect(rows()).toBeElementsArrayOfSize({ gte: 3 });
      const rate=words().$("select:has(option[value='1000000'])");
      await rate.selectByAttribute("value","1000000");
      for (const width of [900,960,1024,1920]) {
        await browser.setViewport({width,height:800});
        if(width===1920)await expect($$(".words-groups")).toBeElementsArrayOfSize({gte:1});
        const layout=await browser.execute(async()=>{
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const checks=[...document.querySelectorAll<HTMLElement>(".words-table tr[data-word]")].flatMap(row=>{
            const dp=row.querySelector(".words-dispersion"), groups=row.querySelector(".words-groups");
            if(!dp||!groups||groups.getClientRects().length===0)return [];
            const last=dp.lastChild!;
            const range=document.createRange(); range.selectNodeContents(last);
            return [range.getBoundingClientRect().right<=groups.getBoundingClientRect().left+0.5];
          });
          const shortForms=[...document.querySelectorAll<HTMLElement>(".words-table[aria-label='Lemma'] .words-word.is-fold")].flatMap(button=>{
            const node=button.firstChild;
            if(!node||node.nodeType!==Node.TEXT_NODE||!node.textContent||node.textContent.length>3)return [];
            const range=document.createRange();range.selectNodeContents(node);
            return [range.getClientRects().length<=1];
          });
          const pane=document.querySelector("#words-view")!;
          return {checked:checks.length,overlap:checks.filter(ok=>!ok).length,brokenShortForms:shortForms.filter(ok=>!ok).length,
            overflow:Math.max(0,pane.scrollWidth-pane.clientWidth)};
        });
        if(width===1920)expect(layout.checked).toBeGreaterThan(0);
        expect(layout.overlap).toBe(0);
        expect(layout.brokenShortForms).toBe(0);
        expect(layout.overflow).toBe(0);
      }
    });

    it(`fits in the window at a text size of ${fontSize}, with each list, an open row, the menu and the dialogue`, async () => {
      await openWords(fontSize);
      await chooseScope("Letters");
      const outside = () => browser.execute(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const past = (element: Element | null) => element ? element.scrollWidth - element.clientWidth : 0;
        const bar = document.querySelector(".frame-bar-content")!;
        const boxes = [...bar.children].filter((each) => each.getClientRects().length > 0).map((each) => each.getBoundingClientRect());
        const dialogue = document.querySelector("dialog[open]")?.getBoundingClientRect();
        const menu = document.querySelector("#scope-menu:not([hidden])")?.getBoundingClientRect();
        return {
          overflow: Math.max(past(document.documentElement), past(document.querySelector("#words-view")), past(bar), past(document.querySelector(".texts-list"))),
          overlap: boxes.some((box, index) => index > 0 && box.left < boxes[index - 1]!.right - 0.5),
          beyond: [dialogue, menu].some((box) => box && (box.left < 0 || box.right > innerWidth || box.bottom > innerHeight)),
        };
      });
      for (const width of [760, 1024, 1200, 1920]) {
        await browser.setViewport({ width, height: 800 });
        for (const name of ["Whole corpus", "Letters"]) {
          await chooseScope(name);
          for (const list of ["Types", "Lemmas", "Stems", "Parts of speech"]) {
            await tab(list).click();
            await expect(rows()).toBeElementsArrayOfSize({ gte: 3 });
            if (list !== "Types" && !await $(".words-detail").isExisting()) {
              await $("tr[data-word] button").click();
              await expect($(".words-detail-parts")).toBeExisting();
            }
            expect({ width, name, list, ...await outside() })
              .toEqual({ width, name, list, overflow: 0, overlap: false, beyond: false });
          }
        }
        // The names of the project and of the texts are read whole, at the expense of the application's own.
        if (fontSize === 16) {
          expect(await browser.execute(() => [...document.querySelectorAll(".frame-project > span:first-child, #scope-button > span:first-child")]
            .map((name) => name.scrollWidth <= name.clientWidth + 1))).toEqual([true, true]);
        }
        await scope().click();
        expect({ width, menu: true, ...await outside() }).toEqual({ width, menu: true, overflow: 0, overlap: false, beyond: false });
        await $("#scope-menu").$("button*=Selected texts").click();
        await expect($(".texts-dialogue")).toBeDisplayed();
        expect({ width, dialogue: true, ...await outside() }).toEqual({ width, dialogue: true, overflow: 0, overlap: false, beyond: false });
        await browser.keys("Escape");
      }
    });
  }
});
