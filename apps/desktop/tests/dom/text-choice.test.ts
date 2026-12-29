import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TextSize } from "../../src/features/analyse/corpus/answers";
import { TextChoice } from "../../src/features/analyse/scope/choice";
import { ScopeControl } from "../../src/features/analyse/scope/control";
import { knownAnswers } from "../known-corpus";

vi.mock("../../src/features/analyse/ipc", () => ({}));

const { groups, documents, overview } = knownAnswers;
const allTexts: TextSize[] = documents.items.map(({ id, relativePath, sourcePath, tokenCount }) =>
  ({ id, path: relativePath, sourcePath, tokens: Number(tokenCount) }));
const [reports, letters] = groups.map(({ documentIds }) => documentIds) as [number[], number[]];

let choice: TextChoice;
let button: HTMLButtonElement;
let menu: HTMLElement;
let anchor: HTMLElement;
let failed: ReturnType<typeof vi.fn>;
let texts: () => Promise<readonly TextSize[]>;

const all = <E extends HTMLElement = HTMLElement>(selector: string, from: ParentNode = document): E[] =>
  [...from.querySelectorAll<E>(selector)];
const one = <E extends HTMLElement = HTMLElement>(selector: string, from: ParentNode = document): E => {
  const found = from.querySelector<E>(selector);
  if (!found) throw new Error(`${selector} is missing`);
  return found;
};
const words = (selector: string): string[] => all(selector).map((element) => element.textContent ?? "");
const named = (label: string): HTMLButtonElement => {
  const found = all<HTMLButtonElement>("button").find((each) => each.textContent === label);
  if (!found) throw new Error(`No button ${label}`);
  return found;
};
const press = (target: Element, key: string): void => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
};
const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve));
const openDialogue = async (): Promise<HTMLDialogElement> => {
  if (menu.hidden) button.click();
  one("[data-scope='own']").click();
  await settle();
  return one<HTMLDialogElement>("dialog");
};
const filter = (text: string): void => {
  const field = one<HTMLInputElement>(".texts-filter");
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const tickBox = (selector: string): void => one<HTMLInputElement>(selector, one("dialog")).click();
const size = (): string => one("dialog footer p").textContent!;

function start(chosenGroups = groups, count = overview.documentCount): void {
  document.body.innerHTML = '<div id="anchor" hidden><button aria-expanded="false"><span></span></button><div id="menu" hidden></div></div>';
  anchor = one("#anchor");
  button = one<HTMLButtonElement>("button", anchor);
  menu = one("#menu");
  choice = new TextChoice();
  failed = vi.fn();
  texts = async () => allTexts;
  new ScopeControl({ anchor, button, menu }, choice, () => texts(), failed);
  if (count > 0) choice.receive(chosenGroups, count);
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  start();
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("the button in the bar", () => {
  it("is there from two texts on, once there is an analysis", () => {
    expect(anchor.hidden).toBe(false);
    expect(button.textContent).toBe("Whole corpus");
    choice.reset();
    expect(anchor.hidden).toBe(true);
    start(groups.slice(0, 1), 1);
    expect(anchor.hidden).toBe(true);
  });

  it("lists the whole corpus, the subcorpora with their sizes, and the selected texts", () => {
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(words("#menu button")).toEqual([
      "Whole corpus8 texts", "Reports4 texts, 1,480 tokens", "Letters4 texts, 520 tokens", "Selected texts",
    ]);
    expect(document.activeElement).toBe(one("[data-scope='whole']"));
    one("[data-scope='1']").click();
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe("Letters");
    expect(button.classList.contains("is-chosen")).toBe(true);
    expect(choice.scope).toMatchObject({ subcorpus: 1, name: "Letters", selection: { allDocuments: false, ids: letters } });
    button.click();
    expect(all("[aria-pressed='true']", menu).map((each) => each.dataset.scope)).toEqual(["1"]);
  });

  it("lists only the first and the last without subcorpora", async () => {
    start(groups.slice(0, 1), 8);
    button.click();
    expect(words("#menu button")).toEqual(["Whole corpus8 texts", "Selected texts"]);
    const dialogue = await openDialogue();
    expect(all(".texts-group", dialogue)).toHaveLength(1);
    expect(all(".texts-row [data-text]", dialogue)).toHaveLength(8);
  });

  it("adds the subcorpora to a menu that is open when they arrive", () => {
    start([], 8);
    button.click();
    expect(words("#menu button")).toEqual(["Whole corpus8 texts", "Selected texts"]);
    choice.receive(groups, 8);
    expect(menu.hidden).toBe(false);
    expect(all("#menu [data-scope]").map((each) => each.dataset.scope)).toEqual(["whole", "0", "1", "own"]);
    expect(document.activeElement).toBe(one("[data-scope='whole']"));
  });

  it("is used with the keyboard", () => {
    button.click();
    press(document.activeElement!, "ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.scope).toBe("0");
    press(document.activeElement!, "End");
    expect((document.activeElement as HTMLElement).dataset.scope).toBe("own");
    press(document.activeElement!, "Home");
    press(document.activeElement!, "ArrowUp");
    expect((document.activeElement as HTMLElement).dataset.scope).toBe("whole");
    press(document.activeElement!, "Escape");
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    button.click();
    document.body.click();
    expect(menu.hidden).toBe(true);
  });
});

describe("the choice", () => {
  it("is told once for each change, and not when it stays the same", () => {
    const told = vi.fn();
    choice.onChange(told);
    choice.chooseSubcorpus(0);
    choice.chooseSubcorpus(0);
    expect(told).toHaveBeenCalledTimes(1);
    choice.chooseWhole();
    choice.chooseWhole();
    expect(told).toHaveBeenCalledTimes(2);
    choice.chooseTexts(new Set());
    expect(told).toHaveBeenCalledTimes(2);
  });

  it("of every text of one subcorpus, or of all of them, is that of the menu", () => {
    choice.chooseTexts(new Set([...letters].reverse()));
    expect(choice.scope).toMatchObject({ subcorpus: 1, name: "Letters" });
    choice.chooseTexts(new Set(allTexts.map(({ id }) => id)));
    expect(choice.scope).toMatchObject({ subcorpus: null, ids: null, name: null, selection: { allDocuments: true } });
    choice.chooseTexts(new Set([5, 0]));
    expect(choice.scope).toMatchObject({ subcorpus: null, name: "2 texts", selection: { allDocuments: false, ids: [0, 5] } });
    choice.chooseTexts(new Set([5]));
    expect(choice.scope.name).toBe("1 text");
  });

  it("lasts until the next build", () => {
    choice.chooseSubcorpus(0);
    choice.reset();
    choice.receive(groups, 8);
    expect(button.textContent).toBe("Whole corpus");
  });
});

describe("the dialogue", () => {
  it("lists the texts by subcorpus with the present choice", async () => {
    choice.chooseTexts(new Set([letters[0]!, reports[1]!, reports[2]!]));
    const dialogue = await openDialogue();
    expect(dialogue.open).toBe(true);
    expect(one("h2", dialogue).textContent).toBe("Selected texts");
    expect(words("dialog .corpus-lead:not([hidden])")).toEqual(["The selection applies to Words and Search."]);
    expect(words(".texts-group button")).toEqual(["Reports2 of 4", "Letters1 of 4"]);
    expect(all<HTMLInputElement>(".texts-group input").map((box) => box.indeterminate)).toEqual([true, true]);
    expect(words("label.texts-row")).toHaveLength(8);
    expect(words("label.texts-row")[0]).toBe("drains.txt200 tokens");
    expect(all<HTMLInputElement>("label.texts-row input").filter((box) => box.checked).map((box) => Number(box.dataset.text)))
      .toEqual([reports[1], reports[2], letters[0]]);
    expect(size()).toBe("3 of 8 texts, 740 tokens");
  });

  it("chooses texts, whole subcorpora, and what the filter shows", async () => {
    const dialogue = await openDialogue();
    expect(size()).toBe("8 of 8 texts, 2,000 tokens");
    named("Clear selection").click();
    expect(size()).toBe("0 of 8 texts, 0 tokens");
    expect(named("Apply").disabled).toBe(true);
    tickBox(`[data-text='${letters[0]}']`);
    expect(size()).toBe("1 of 8 texts, 100 tokens");
    tickBox("[data-group='0']");
    expect(size()).toBe("5 of 8 texts, 1,580 tokens");
    const group = one<HTMLInputElement>("[data-group='0']", dialogue);
    expect([group.checked, group.indeterminate]).toEqual([true, false]);

    filter("ROAD");
    expect(words(".texts-row")).toEqual(["Reports1 of 1", "roads.txt400 tokens"]);
    named("Clear selection").click();
    expect(size()).toBe("4 of 8 texts, 1,180 tokens");
    named("Select all").click();
    expect(size()).toBe("5 of 8 texts, 1,580 tokens");
    filter("reports");
    expect(words(".texts-row")).toEqual([]);
    expect(one(".texts-empty").hidden).toBe(false);
    expect(one(".texts-empty").textContent).toBe("No title matches the filter.");
    filter("");
    named("Apply").click();
    expect(dialogue.open).toBe(false);
    expect(button.textContent).toBe("5 texts");
    button.click();
    expect(words("#menu button").at(-1)).toBe("Selected texts: 5");
  });

  it("changes nothing when it is cancelled", async () => {
    choice.chooseSubcorpus(1);
    const { scope } = choice;
    const dialogue = await openDialogue();
    named("Select all").click();
    named("Cancel").click();
    expect(dialogue.open).toBe(false);
    expect(choice.scope).toBe(scope);
    await openDialogue();
    expect(size()).toBe("4 of 8 texts, 520 tokens");
  });

  it("closes and opens a subcorpus, with the focus on its button", async () => {
    await openDialogue();
    one("[data-open='0']").click();
    expect(words("label.texts-row")).toHaveLength(4);
    expect(one("[data-open='0']").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(one("[data-open='0']"));
    tickBox("[data-group='0']");
    expect(size()).toBe("4 of 8 texts, 520 tokens");
    one("[data-open='0']").click();
    expect(words("label.texts-row")).toHaveLength(8);
  });

  it("says why it cannot open", async () => {
    texts = () => Promise.reject(new Error("The analysis is not built."));
    button.click();
    one("[data-scope='own']").click();
    await settle();
    expect(failed).toHaveBeenCalledWith("Error: The analysis is not built.");
    expect(document.querySelector("dialog[open]")).toBeNull();
  });
});

describe("the dialogue with ten thousand texts", () => {
  const many: TextSize[] = Array.from({ length: 10_000 }, (_, id) =>
    ({ id, path: `${id < 6000 ? "A" : "B"}/text ${id}.txt`, sourcePath: `/${id}`, tokens: 10 }));
  const two = [0, 1].map((group) => ({
    name: group ? "B" : "A", path: null, tokenCount: 0,
    documentIds: many.filter(({ id }) => (id >= 6000) === (group === 1)).map(({ id }) => id),
  }));

  beforeEach(() => {
    start(two, many.length);
    texts = async () => many;
  });

  it("opens with its subcorpora closed, and keeps in the document only the rows in view", async () => {
    await openDialogue();
    expect(words(".texts-row")).toEqual(["A6,000 of 6,000", "B4,000 of 4,000"]);
    one("[data-open='0']").click();
    expect(all(".texts-row").length).toBeLessThan(60);
    expect(one(".rows-track").style.getPropertyValue("--rows-height")).toBe(`${6002 * 38}px`);

    const list = one(".texts-list");
    list.scrollTop = 6002 * 38 - 600;
    list.dispatchEvent(new Event("scroll"));
    const last = all(".texts-row").at(-1)!;
    expect(last.textContent).toBe("B4,000 of 4,000");
    expect(all(".texts-row").length).toBeLessThan(60);
    expect(all("label.texts-row").at(-1)!.textContent).toBe("text 5999.txt10 tokens");
  });

  it("moves with the arrows through rows that are not in the document yet", async () => {
    await openDialogue();
    one("[data-open='0']").click();
    one("[data-row='1'] input").focus();
    for (let step = 0; step < 80; step += 1) press(document.activeElement!, "ArrowDown");
    expect(document.activeElement!.closest(".texts-row")!.textContent).toBe("text 80.txt10 tokens");
  });

  it("chooses thousands at once in little time", async () => {
    await openDialogue();
    const started = performance.now();
    filter("9");
    named("Clear selection").click();
    filter("");
    const left = many.filter(({ id }) => !String(id).includes("9")).length;
    expect(size()).toBe(`${left.toLocaleString("en-GB")} of 10,000 texts, ${(left * 10).toLocaleString("en-GB")} tokens`);
    named("Apply").click();
    expect(choice.scope.ids!.size).toBe(left);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
