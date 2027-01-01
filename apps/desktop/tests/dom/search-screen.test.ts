import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConcordanceQuery } from "../../src/generated/ConcordanceQuery";
import type { ConcordanceResult } from "../../src/generated/ConcordanceResult";
import { decimal } from "../../src/features/analyse/corpus/format";
import { TextChoice } from "../../src/features/analyse/scope/choice";
import { medianOf } from "../../src/features/analyse/search/dispersion-figure";
import { LinePages } from "../../src/features/analyse/search/line-pages";
import { contextPieces, markOccurrences } from "../../src/features/analyse/search/line-text";
import { SearchScreen, type SearchScreenState } from "../../src/features/analyse/search/screen";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { knownAnswers } from "../known-corpus";
import { knownTexts, numbered } from "../known-texts";
import { STEMS, STOPWORDS } from "../known-words";
import { plainCore } from "../plain-core";

const invoke = vi.hoisted(() => vi.fn());
const saveSvgFile = vi.hoisted(() => vi.fn());
vi.mock("../../src/app/system-ipc", () => ({ invoke, listen: vi.fn() }));
vi.mock("../../src/plots/save-svg", () => ({ saveSvgFile }));

const known = numbered(knownTexts);
const core = plainCore(known, { stems: STEMS, stopwords: STOPWORDS });
const config = createDefaultCleaningConfig();
const { overview, groups } = knownAnswers;
const actions = {
  build: vi.fn(), openPrepare: vi.fn(), texts: vi.fn(), chooseSubcorpus: vi.fn(), chooseScope: vi.fn(), cancel: vi.fn(),
};
let choice: TextChoice;
let root: HTMLElement;
let screen: SearchScreen;
let state: SearchScreenState;
/** Answers that wait to be let go, by command. */
let held: Map<string, Array<() => void>>;

const all = <E extends Element = HTMLElement>(selector: string, from: ParentNode = root): E[] => [...from.querySelectorAll<E>(selector)];
const one = <E extends Element = HTMLElement>(selector: string, from: ParentNode = root): E => {
  const found = from.querySelector<E>(selector);
  if (!found) throw new Error(`${selector} is missing`);
  return found;
};
const words = (selector: string, from: ParentNode = root): string[] => all(selector, from).map((element) => element.textContent ?? "");
const named = (label: string, from: ParentNode = root): HTMLButtonElement => {
  const found = all<HTMLButtonElement>("button", from).find((each) => each.textContent === label && !each.closest("[hidden]"));
  if (!found) throw new Error(`No button ${label}`);
  return found;
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve));
};
const click = async (target: Element): Promise<void> => {
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await settle();
};
const press = (target: Element, key: string): void => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  if (!event.defaultPrevented) screen.key(event);
};
const field = (): HTMLInputElement => one<HTMLInputElement>(".ask-query");
const submit = async (): Promise<void> => {
  one("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
};
const search = async (query: string): Promise<void> => {
  field().value = query;
  await submit();
};
const open = (tab: string): Promise<void> => click(named(tab, one("[role='tablist']")));
const control = (label: string): HTMLInputElement | HTMLSelectElement => {
  const found = all("label").find((each) => each.textContent!.startsWith(label) && !each.closest("[hidden]"));
  if (!found) throw new Error(`No control ${label}`);
  return one<HTMLSelectElement>("select, input", found);
};
const set = async (label: string, value: string): Promise<void> => {
  const target = control(label);
  target.value = value;
  target.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
};
const answer = (): string => one(".ask-answer > p").textContent!;
const small = (): string => one(".ask-answer > small").textContent!;
const line = (index: number): HTMLElement => one(`[data-line='${index}']`);
const heading = (name: string): HTMLButtonElement => all<HTMLButtonElement>(".lines-place").find((each) => each.firstChild?.textContent === name)!;
const orders = (): string[] => all(".lines-place[aria-pressed='true']").map((each) => each.textContent!);
const reader = (): HTMLElement => one(".search-reader");
const asked = <Query>(command: string): Query[] =>
  invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => (args as { query: Query }).query);
const lastLines = (): ConcordanceQuery => asked<ConcordanceQuery>("search_concordance_command").at(-1)!;
const render = async (change: Partial<SearchScreenState> = {}): Promise<void> => {
  state = { ...state, ...change };
  screen.render(state);
  await settle();
};
const choose = async (act: () => void): Promise<void> => {
  act();
  await render({ scope: choice.scope });
};
/** Keep the answers of a command until they are let go. */
const hold = (command: string): (() => Promise<void>) => {
  const waiting: Array<() => void> = [];
  held.set(command, waiting);
  return async () => {
    if (held.get(command) === waiting) held.delete(command);
    waiting.forEach((release) => release());
    await settle();
  };
};
const count = (word: string, texts = known): number => texts.reduce((sum, text) => sum + text.words.filter((each) => each === word).length, 0);

beforeEach(async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Object.values(actions).forEach((action) => action.mockReset());
  actions.texts.mockResolvedValue(known.map(({ path, words: { length } }, id) => ({ id, path, sourcePath: path, tokens: length })));
  saveSvgFile.mockReset();
  held = new Map();
  invoke.mockReset().mockImplementation(async (command: keyof typeof core, args: never) => {
    const waiting = held.get(command);
    if (waiting) await new Promise<void>((resolve) => waiting.push(resolve));
    return core[command](args);
  });
  choice = new TextChoice();
  choice.receive(groups, overview.documentCount);
  document.body.innerHTML = '<section class="corpus-view search-view"></section>';
  root = one(".search-view", document);
  screen = new SearchScreen(root, actions);
  state = {
    overview, config, stale: false, building: false, progress: null, notice: null, run: 1,
    build: { config, corpusVersion: 1, language: "en", ask: (question) => question() },
    scope: choice.scope, subcorpora: choice.subcorpora, project: "Garden texts",
  };
  await render();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("the states of the analysis", () => {
  it("are those of the Corpus screen", async () => {
    await render({ overview: null, config: null });
    expect(one("h1").textContent).toBe("Analysis not built");
    named("Build analysis").click();
    expect(actions.build).toHaveBeenCalledOnce();
    await render({ building: true });
    expect(one("h1").textContent).toBe("Building the analysis");
    await render({ building: false, notice: "The disk is full." });
    expect(one("[role='alert']").textContent).toBe("The disk is full.");
    await render({ overview, config, notice: null, stale: true, run: 2 });
    expect(one(".corpus-stale").hidden).toBe(false);
    expect(field()).toBeTruthy();
  });

  it("begin again with each build, and keep the settings of the tabs", async () => {
    await search("garden");
    await click(named("Left context"));
    await render({ run: 2 });
    expect(field().value).toBe("");
    await search("garden");
    expect(orders()).toEqual(["3L3", "2L2", "1L1"]);
    screen.reset();
    await render({ run: 3 });
    await search("garden");
    expect(orders()).toEqual(["1R1", "2R2", "3R3"]);
  });
});

describe("a query", () => {
  it("is not written yet when the screen opens", () => {
    expect(one(".search-empty").textContent).toMatch(/^Word or phrase\. Examples: \w+, \w+, \w+, \w+\.$/);
    expect(one(".view-tabs").hidden).toBe(true);
  });

  it("is described with its occurrences, its texts, the subcorpus with most of them and DP", async () => {
    await search("garden");
    const total = count("garden");
    const letters = known.filter(({ path }) => path.startsWith("Letters/"));
    expect(count("garden", letters)).toBe(total);
    expect(answer()).toBe(`${total} occurrences in 4 of 8 texts. 100% of the occurrences and 26% of the tokens are in Letters.`);
    expect(small()).toBe("DP 0.74 (0.19)");
    await search("bramble");
    expect(answer()).toMatch(/^1 occurrence in 1 of 8 texts\./);
  });

  it("without occurrences says so, with words to begin with", async () => {
    await search("nowhere");
    expect(answer()).toBe("");
    expect(one(".search-empty").textContent).toMatch(/^No occurrences of “nowhere”\. Examples: /);
    expect(one(".view-tabs").hidden).toBe(true);
    const word = one(".search-example").textContent!;
    await click(one(".search-example"));
    expect(field().value).toBe(word);
    expect(answer()).toContain(`${count(word)} occurrence`);
    await search("");
    expect(one(".search-empty").textContent).toMatch(/^Word or phrase\./);
  });

  it("follows the choice of texts, and names no subcorpus then", async () => {
    await search("the");
    await choose(() => choice.chooseSubcorpus(1));
    expect(answer()).toBe("52 occurrences in 4 of 4 texts.");
    expect(small()).toBe("DP 0.00 (0.09), subcorpus: Letters");
    await choose(() => choice.chooseTexts(new Set([0, 4, 7])));
    expect(small()).toBe("DP 0.00 (0.05), 3 texts selected");
    await search("nowhere");
    expect(one(".search-empty").textContent).toMatch(/^No occurrences of “nowhere” in 3 texts\./);
  });

  it("can tell capitals apart", async () => {
    await search("Garden");
    expect(answer()).toContain("26 occurrences");
    await click(one(".ask-case"));
    expect(one(".ask-case").getAttribute("aria-pressed")).toBe("true");
    expect(one(".search-empty").textContent).toContain("No occurrences of “Garden”");
  });

  it("is opened by another screen on its lines", async () => {
    await search("garden");
    await open("Dispersion");
    screen.search("stone house", false);
    await render();
    expect(field().value).toBe("stone house");
    expect(one(".search-lines").hidden).toBe(false);
    expect(line(0).textContent).toContain("stone house");
  });

  it("is completed from the frequency list with the keyboard", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    field().value = "ga";
    field().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    await settle();
    expect(words("[role='option']")).toEqual([`gate${count("gate")}`, `garden${count("garden")}`]);
    expect(field().getAttribute("aria-expanded")).toBe("true");
    press(field(), "ArrowDown");
    press(field(), "ArrowDown");
    expect(one("[role='option'][aria-selected='true']").dataset.word).toBe("garden");
    await submit();
    expect(field().value).toBe("garden");
    expect(answer()).toContain("26 occurrences");
    expect(one(".search-suggestions").hidden).toBe(true);
  });
});

describe("a search that takes long", () => {
  const long = async (query: string): Promise<() => Promise<void>> => {
    const release = hold("search_concordance_command");
    await search(query);
    await new Promise((resolve) => setTimeout(resolve, 320));
    return release;
  };
  const waiting = (): string => one(".ask-answer > div").textContent!;

  it("says how many texts it has read, and leaves Cancel in its place", async () => {
    const release = await long("garden");
    expect(waiting()).toBe("Searching.Cancel");
    const cancel = named("Cancel");
    screen.progress({ filesDone: 3, filesTotal: 8, currentPhase: "searching" });
    expect(waiting()).toBe("Searching. 3 of 8 texts read.Cancel");
    screen.progress({ filesDone: 2, filesTotal: 8, currentPhase: "searching" });
    expect(waiting()).toBe("Searching. 3 of 8 texts read.Cancel");
    expect(named("Cancel")).toBe(cancel);
    await release();
    expect(one(".ask-answer > div").hidden).toBe(true);
    expect(answer()).toContain("26 occurrences");
  });

  it("gives back the former search with its query, its case and its texts when it is cancelled", async () => {
    await search("garden");
    await choose(() => choice.chooseSubcorpus(1));
    const former = choice.scope;
    const release = hold("search_concordance_command");
    await choose(() => choice.chooseWhole());
    field().value = "the";
    one(".ask-case").click();
    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(one(".search-stage").hidden).toBe(true);
    actions.chooseScope.mockImplementation((scope) => {
      choice.restore(scope);
      screen.render(state = { ...state, scope: choice.scope });
    });
    named("Cancel").click();
    await settle();
    expect(actions.cancel).toHaveBeenCalledOnce();
    expect(choice.scope).toBe(former);
    expect([field().value, one(".ask-case").getAttribute("aria-pressed")]).toEqual(["garden", "false"]);
    expect(answer()).toBe("26 occurrences in 4 of 4 texts.");
    expect(one(".search-stage").hidden).toBe(false);
    await release();
    expect(answer()).toBe("26 occurrences in 4 of 4 texts.");
    expect(line(0).textContent).toContain("garden");
  });

  it("is thrown away when another one has taken its place", async () => {
    const release = hold("search_concordance_command");
    await search("the");
    held.delete("search_concordance_command");
    await search("garden");
    await release();
    expect(field().value).toBe("garden");
    expect(answer()).toContain("26 occurrences");
  });

  it("does not show the lines of the former order as if they were the new ones", async () => {
    await search("garden");
    const release = hold("search_concordance_command");
    await click(named("Corpus order"));
    expect(one(".lines-list").getAttribute("aria-busy")).toBe("true");
    await release();
    expect(one(".lines-list").hasAttribute("aria-busy")).toBe(false);
  });

  it("counts the texts of each part of the work afresh", async () => {
    const release = await long("garden");
    screen.progress({ filesDone: 8, filesTotal: 8, currentPhase: "buildingIndex" });
    expect(waiting()).toContain("8 of 8 texts read.");
    screen.progress({ filesDone: 1, filesTotal: 8, currentPhase: "searching" });
    expect(waiting()).toContain("1 of 8 texts read.");
    await release();
  });

  it("reports what went wrong", async () => {
    invoke.mockRejectedValueOnce("The index could not be read.");
    await search("garden");
    expect(answer()).toBe("The index could not be read.");
  });

  it("keeps the lines when the collocates or the text of a line cannot be read", async () => {
    await search("garden");
    const refuse = (refused: string): void => {
      invoke.mockImplementation(async (command: keyof typeof core, args: never) => {
        if (command === refused) throw new Error("Too many tokens.");
        return core[command](args);
      });
    };
    refuse("query_concordance_collocations_command");
    await open("Collocates");
    expect(one(".collocates-side").textContent).toContain("Too many tokens.");
    refuse("expand_concordance_context_command");
    await open("Concordance");
    expect(line(0).textContent).toContain("garden");
    await click(line(0));
    expect(one("[role='alert']", reader()).textContent).toContain("Too many tokens.");
    expect(answer()).toContain("26 occurrences");
  });
});

describe("the strip", () => {
  it("has a part for each subcorpus, which can be chosen", async () => {
    await search("the");
    const parts = all(".search-part");
    expect(parts.map((part) => part.getAttribute("aria-label"))).toEqual([
      "Reports: 148 occurrences in 4 of 4 texts", "Letters: 52 occurrences in 4 of 4 texts",
    ]);
    expect(words(".search-part")).toEqual(["Reports 148", "Letters 52"]);
    parts[1].click();
    expect(actions.chooseSubcorpus).toHaveBeenCalledWith(1);
    await choose(() => choice.chooseSubcorpus(1));
    expect(all(".search-part")[1].getAttribute("aria-pressed")).toBe("true");
    expect(all(".search-part")[0].getAttribute("aria-label")).toBe("Reports");
  });

  it("marks the places of the occurrences", async () => {
    await search("bramble");
    const path = one<SVGPathElement>(".search-mark").getAttribute("d")!;
    expect(path.match(/M/g)).toHaveLength(1);
    // The eighth word of the first letter, after all the reports.
    const x = Number(path.match(/M([\d.]+)/)![1]);
    expect(x).toBeGreaterThan(1000 * 1480 / 2000);
    expect(x).toBeLessThan(1000 * 1520 / 2000 + 6);
  });

  it("has no parts in a corpus without subcorpora", async () => {
    choice.receive([], overview.documentCount);
    invoke.mockImplementation(async (command: keyof typeof core, args: never) => {
      const result = core[command](args);
      if (command !== "query_concordance_profile_command") return result;
      const { groups: parts, ...profile } = result as ReturnType<typeof core["query_concordance_profile_command"]>;
      return { ...profile, groups: [parts[1]] };
    });
    await render({ subcorpora: choice.subcorpora });
    await search("garden");
    expect(answer()).toBe("26 occurrences in 4 of 8 texts.");
    expect(all(".search-part")).toHaveLength(0);
    await open("Dispersion");
    expect(one(".dispersion-lead").textContent).toContain("the median of all texts in the corpus");
  });
});

describe("the lines", () => {
  beforeEach(() => search("garden"));

  it("are one for each occurrence, and only those in view are in the document", async () => {
    await search("the");
    const list = one(".lines-list");
    expect(list.getAttribute("role")).toBe("listbox");
    expect(line(0).getAttribute("aria-setsize")).toBe("200");
    expect(all(".line").length).toBeLessThan(60);
    list.scrollTop = 199 * 32;
    list.dispatchEvent(new Event("scroll"));
    await settle();
    expect(line(199).querySelector(".is-node")!.textContent).toBe("the");
  });

  it("are ordered by the headings, in the order in which they are chosen", async () => {
    expect(orders()).toEqual(["1R1", "2R2", "3R3"]);
    await click(heading("Text"));
    expect(orders()).toEqual(["Text"]);
    expect(lastLines().sortKeys).toEqual(["filePosition"]);
    await click(heading("1L"));
    await click(heading("Node"));
    await click(heading("2R"));
    expect(orders()).toEqual(["1L1", "Node2", "2R3"]);
    expect(heading("Node").getAttribute("aria-label")).toBe("Sort key 2: node");
    expect(lastLines().sortKeys).toEqual(["left1", "node", "right2"]);
    await click(heading("Node"));
    expect(orders()).toEqual(["1L1", "2R2"]);
    await click(heading("3L"));
    await click(heading("3R"));
    expect(orders()).toEqual(["3R1"]);
    await click(heading("3R"));
    expect(orders()).toEqual(["Text"]);
  });

  it("are the only thing asked for when their order or their filter changes", async () => {
    const others = (): number => invoke.mock.calls.filter(([command]) =>
      ["query_concordance_profile_command", "query_concordance_collocations_command"].includes(command as string)).length;
    const before = others();
    await click(named("Left context"));
    await click(one("[data-word]", one(".lines-beside .is-right")));
    await set("Context", "5");
    expect(others()).toBe(before);
  });

  it("darken no word in the order of the corpus, and give the whole name of the text", async () => {
    await click(named("Corpus order"));
    expect(all("em", one(".lines-list"))).toHaveLength(0);
    const title = one(".is-title", line(0));
    expect(title.title.endsWith(title.textContent!)).toBe(true);
  });

  it("are the lines of the core in each of the ready orders", async () => {
    for (const [name, sortKeys] of [
      ["Left context", ["left1", "left2", "left3"]], ["Right context", ["right1", "right2", "right3"]], ["Corpus order", ["filePosition"]],
    ] as const) {
      if (named(name).getAttribute("aria-pressed") !== "true") await click(named(name));
      expect(all(".view-tools:not([hidden]) [aria-pressed='true']").map((each) => each.textContent)).toEqual([name]);
      const { rows } = core.search_concordance_command({ query: { ...lastLines(), sortKeys: [...sortKeys], offset: 0, limit: 20 } });
      expect(all(".line").slice(0, 20).map((each) => [...each.children].slice(0, 3).map((part) => part.textContent!.trim())))
        .toEqual(rows!.map(({ leftText, node, rightText }) => [leftText!.trim(), node, rightText!.trim()]));
    }
  });

  it("darken the words that order them, the first key heavier", async () => {
    const marks = (role: string): string[] => words(`em.${role}`, line(0));
    const [, , right] = line(0).children;
    const [first, second, third] = right.textContent!.trim().split(" ");
    expect(marks("is-key-1")).toEqual([first]);
    expect([...marks("is-key-2"), ...marks("is-key-3")]).toEqual([second, third]);
  });

  it("are filtered by a word beside the query, and ordered by its side", async () => {
    const neighbour = one("[data-word='dear']", one(".lines-beside .is-left"));
    expect(neighbour.textContent).toBe("dear8");
    await click(neighbour);
    expect(neighbour.getAttribute("aria-pressed")).toBe("true");
    expect(one(".lines-filter").textContent).toBe("Left neighbour: dear, 8 linesClear filter");
    expect(orders()).toEqual(["3L3", "2L2", "1L1"]);
    expect(lastLines()).toMatchObject({ contextFilter: "dear", contextFilterDirection: "left", contextFilterWindowTokens: 1, windowTokens: 20 });
    expect(all(".line")).toHaveLength(8);
    expect(words("em.is-filter", line(0))).toEqual(["dear"]);
    await click(neighbour);
    expect(one(".lines-filter").hidden).toBe(true);
    expect(all(".line")).toHaveLength(26);
  });

  it("show as many words as are asked for", async () => {
    await set("Context", "3");
    const sides = all(".line").map((each) => [each.children[0], each.children[2]].map((side) => side.textContent!.trim().split(" ").length));
    expect(sides.every(([left, right]) => left === 3 && right <= 3)).toBe(true);
    await set("Context", "0");
    expect(line(0).children[0].textContent!.trim().split(" ").length).toBeGreaterThan(3);
  });

  it("open the text beside them, with every occurrence marked, and follow the line that is read", async () => {
    await click(line(2));
    expect(reader().hidden).toBe(false);
    expect(line(2).getAttribute("aria-selected")).toBe("true");
    expect(one(".lines-list").getAttribute("aria-activedescendant")).toBe("line-2");
    const title = one("h2", reader()).textContent!;
    expect(line(2).querySelector(".is-title")!.textContent).toBe(title);
    expect(one("header p", reader()).textContent).toBe("Letters");
    const text = known.find(({ path }) => path.endsWith(`/${title}`))!;
    expect(all("mark", reader())).toHaveLength(count("garden", [text]));
    expect(all("mark.is-here", reader())).toHaveLength(1);
    expect(one("article", reader()).textContent!.trim()).toBe(text.words.join(" "));

    await click(one("[aria-label='Next line']"));
    expect(line(3).getAttribute("aria-selected")).toBe("true");
    expect(line(2).getAttribute("aria-selected")).toBe("false");
    await click(one("[aria-label='Previous line']"));
    expect(line(2).getAttribute("aria-selected")).toBe("true");
    one("[aria-label='Close the text']").focus();
    await click(one("[aria-label='Close the text']"));
    expect(reader().hidden).toBe(true);
    expect(document.activeElement).toBe(one(".lines-list"));
    expect(one(".lines-list").hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("are read with the keyboard", async () => {
    const list = one(".lines-list");
    list.focus();
    press(list, "Enter");
    await settle();
    expect(line(0).getAttribute("aria-selected")).toBe("true");
    expect(one("[aria-label='Previous line']").getAttribute("aria-disabled")).toBe("true");
    for (const [key, at] of [["ArrowDown", 1], ["j", 2], ["ArrowUp", 1], ["k", 0], ["k", 0]] as const) {
      press(list, key);
      await settle();
      expect(line(at).getAttribute("aria-selected")).toBe("true");
    }
    press(list, "Escape");
    expect(reader().hidden).toBe(true);
    expect(screen.key(new KeyboardEvent("keydown", { key: "Escape" }))).toBe(false);
  });

  it("are copied with the title of the text and the name of the project", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await click(line(0));
    await click(named("Copy line and source"));
    const [left, node, right, title] = [...line(0).children].map((part) => part.textContent!);
    expect(writeText).toHaveBeenCalledWith(`${`${left}${node}${right}`.trim()}\n${title}, Garden texts`);
    expect(one("footer", reader()).textContent).toBe("Copied");
    writeText.mockRejectedValue(new Error("refused"));
    await click(line(1));
    await click(named("Copy line and source"));
    expect(one("footer", reader()).textContent).toBe("Clipboard unavailable");
    vi.unstubAllGlobals();
  });
});

describe("the collocates", () => {
  const rows = (): string[][] => all(".collocates-rows .collocate").map((row) => [...row.children].filter((_, index) => index !== 1).map((cell) => cell.textContent!));
  const note = (): string => one(".collocates-note").textContent!;
  const lastQuery = () => asked<Record<string, unknown>>("query_concordance_collocations_command").at(-1)!;

  beforeEach(async () => {
    await search("garden");
    await open("Collocates");
  });

  it("are asked for when the tab is opened, and are those of the core", async () => {
    const answered = core.query_concordance_collocations_command({ query: lastQuery() as never });
    const attracted = answered.rows.filter(({ o11, o12, o21, o22 }) => o11 / (o11 + o12) > o21 / (o21 + o22));
    expect(rows()).toEqual(attracted.map(({ surface, o11, collocateFrequency, g2 }) =>
      [surface, String(o11), String(collocateFrequency), String(Math.round(g2!))]));
    expect(rows()[0]).toEqual(["road", "25", "25", "104"]);
    expect(note()).toBe("Association lists include only words more frequent inside the window than outside. 1 collocate occurs only inside the window. It has no log ratio and is not in the chart. Pale dots have G² below 10.83, a descriptive reference. At fixed proportions, G² grows with corpus size.");
    const asks = asked("query_concordance_collocations_command").length;
    await open("Concordance");
    await open("Collocates");
    expect(asked("query_concordance_collocations_command")).toHaveLength(asks);
  });

  it("are ordered by any heading, either way, and by another measure", async () => {
    const head = (by: string): HTMLButtonElement => one<HTMLButtonElement>(`[data-by='${by}']`);
    await click(head("nearQuery"));
    expect(lastQuery()).toMatchObject({ sortKey: "nearQuery", sortDirection: "desc" });
    const near = rows().map(([, value]) => Number(value));
    expect(near).toEqual([...near].sort((one_, other) => other - one_));
    expect(note()).toMatch(/^\d+ collocates reach both minimums\./);
    await click(head("nearQuery"));
    expect(lastQuery()).toMatchObject({ sortKey: "nearQuery", sortDirection: "asc" });
    expect(head("nearQuery").getAttribute("aria-pressed")).toBe("true");
    await set("Measure", "logRatio");
    expect(lastQuery()).toMatchObject({ sortMeasure: "logRatio", sortKey: "association", sortDirection: "desc" });
    expect(head("association").textContent).toBe("Log ratio");
    expect(rows().map(([word]) => word)).not.toContain("road");
    expect(note()).toContain("Words without a defined log ratio are omitted when the association list is ordered by log ratio.");
    expect(rows()[0][0]).toBe("morning");
  });

  it("follow the window, the side, the minimums and the stopwords", async () => {
    await set("Window", "1");
    expect(lastQuery()).toMatchObject({ span: 1 });
    expect(all("label").find((each) => each.textContent!.startsWith("Window"))!.textContent).toBe("Windowtoken");
    await click(named("Left"));
    expect(lastQuery()).toMatchObject({ span: 1, direction: "left" });
    expect(rows()[0][0]).toBe("window");
    await set("Minimum co-occurrences", "30");
    expect(one(".collocates-side").textContent).toBe(
      "No collocate has 30 or more co-occurrences within one token on the left and a frequency of 5 or more.");
    await set("Minimum co-occurrences", "5");
    await set("Minimum frequency", "60");
    expect(lastQuery()).toMatchObject({ minCollocateFrequency: 60 });
    const stopwords = control("Hide stopwords") as HTMLInputElement;
    stopwords.checked = true;
    stopwords.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(lastQuery()).toMatchObject({ hideStopwords: true });
  });

  it("take only a window and minimums that the core accepts", async () => {
    await set("Window", "40");
    expect(lastQuery()).toMatchObject({ span: 20 });
    await set("Window", "0");
    expect(lastQuery()).toMatchObject({ span: 1 });
    await set("Window", "");
    expect((control("Window") as HTMLInputElement).value).toBe("1");
    await set("Minimum co-occurrences", "-3");
    expect(lastQuery().minCooccurrence).toBeGreaterThanOrEqual(1);
  });

  it("begin with five tokens on both sides, both minimums at five and G², the highest first", () => {
    expect(lastQuery()).toMatchObject({
      span: 5, direction: "both", minCooccurrence: 5, minCollocateFrequency: 5, hideStopwords: false,
      sortMeasure: "g2", sortKey: "association", sortDirection: "desc",
    });
    expect(all("option", control("Measure")).map((each) => (each as HTMLOptionElement).value))
      .toEqual(["g2", "logRatio", "mi", "mi3", "zScore", "tScore"]);
  });

  it("have their positions on one scale, as shares or as counts, without asking again", async () => {
    const asks = asked("query_concordance_collocations_command").length;
    const { rows: known_ } = core.query_concordance_collocations_command({ query: lastQuery() as never });
    const bars = (word: string): number[] => all<SVGRectElement>(`.collocates-rows [data-word='${word}'] rect:not(.is-query)`)
      .map((bar) => Number(bar.getAttribute("height")));
    const inOrder = (word: string): number[] => {
      const { positionCounts: { left, right } } = known_.find(({ surface }) => surface === word)!;
      return [...left, ...right];
    };
    await click(named("Counts"));
    const most = Math.max(...known_.flatMap(({ positionCounts: { left, right } }) => [...left, ...right]));
    for (const word of ["road", "dear"]) {
      const expected = inOrder(word).map((count) => Math.max(1, count / most * 20));
      bars(word).forEach((height, at) => expect(height).toBeCloseTo(expected[at], 1));
      expect(one(`.collocates-rows [data-word='${word}'] i`).title).toContain(String(Math.max(...inOrder(word))));
    }
    await click(named("Shares"));
    const shares = inOrder("dear").map((count) => count / inOrder("dear").reduce((sum, each) => sum + each, 0));
    const highest = shares.indexOf(Math.max(...shares));
    expect(bars("dear").indexOf(Math.max(...bars("dear")))).toBe(highest);
    expect(asked("query_concordance_collocations_command")).toHaveLength(asks);
  });

  it("do not stand under a window that is not theirs", async () => {
    const release = hold("query_concordance_collocations_command");
    await set("Window", "2");
    expect(one(".collocates-side").textContent).toBe("Computing the collocates");
    expect(all(".search-word")).toHaveLength(0);
    await release();
    expect(rows().length).toBeGreaterThan(0);
  });

  it("have the chart with axes that the measure does not move", async () => {
    const placeOf = (word: string): string => {
      const circle = one("circle", all<SVGGElement>(".search-word").find((each) => each.textContent === word)!);
      return `${circle.getAttribute("cx")} ${circle.getAttribute("cy")}`;
    };
    const before = placeOf("morning");
    const ticks = words(".corpus-tick");
    expect(ticks).toContain("Co-occurrences within 5 tokens");
    await set("Measure", "mi");
    expect(placeOf("morning")).toBe(before);
    expect(words(".corpus-tick")).toEqual(ticks);
  });

  it("mark the chosen one with a ring, and keep its colour", async () => {
    await click(one(".collocates-rows [data-word='dear']"));
    expect(all(".mark-ring")).toHaveLength(1);
    expect(words(".mark-name")).toEqual(["dear"]);
    press(root, "Escape");
    expect(all(".mark-ring")).toHaveLength(0);
  });

  it("have pale dots without a name below the critical value", () => {
    const { rows: known_ } = core.query_concordance_collocations_command({ query: lastQuery() as never });
    const weak = known_.filter(({ g2, logRatio }) => g2! < 10.83 && logRatio !== null);
    expect(all(".search-word.is-pale")).toHaveLength(weak.length);
    expect(all(".search-word.is-pale text")).toHaveLength(0);
  });

  it("open one by one, and lead to their lines within the same window and side", async () => {
    await click(named("Left"));
    const [word] = rows()[0];
    const { rows: known_ } = core.query_concordance_collocations_command({ query: lastQuery() as never });
    const row = known_.find(({ surface }) => surface === word)!;
    await click(one(`.collocates-rows [data-word='${word}']`));
    const facts = Object.fromEntries(all(".collocate-card dl > div").map((each) => [one("dt", each).textContent, one("dd", each).textContent]));
    const expected = (row.o11 + row.o12) * row.collocateFrequency / (row.o11 + row.o12 + row.o21 + row.o22);
    expect(facts).toEqual({
      "Co-occurrences": String(row.o11), Expected: expected.toFixed(1), "Corpus frequency": String(row.collocateFrequency),
      "G²": row.g2!.toFixed(1), "Log ratio": row.logRatio?.toFixed(2) ?? "none", MI: row.mi!.toFixed(2),
      "MI³": row.mi3!.toFixed(2), "z-score": row.zScore!.toFixed(2), "t-score": row.tScore!.toFixed(2),
    });
    expect(one(".collocate-totals").textContent).toBe(
      `Of ${(row.o11 + row.o12 + row.o21 + row.o22).toLocaleString("en-GB")} tokens outside the query, ${row.o11 + row.o12} are in the windows.`);
    expect(words(".collocate-ends span")).toEqual(["5 left", ""]);
    const lines = all(".collocate-line");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((each) => each.querySelector("em")?.textContent === word)).toBe(true);
    await click(named(`Show ${row.o11} lines`));
    expect(one(".search-lines").hidden).toBe(false);
    expect(one(".lines-filter").textContent).toBe(`Collocate: ${word}, ${row.o11} linesClear filter`);
    expect(lastLines()).toMatchObject({ contextFilter: word, contextFilterDirection: "left", contextFilterWindowTokens: 5 });

    await open("Collocates");
    expect(one("h2").textContent).toBe(word);
    press(root, "Escape");
    expect(one(".collocates-list")).toBeTruthy();
  });

  it("open a line of the card with its text", async () => {
    await click(one(".collocates-rows [data-word='dear']"));
    const third = all(".collocate-line")[2].textContent!;
    await click(all(".collocate-line")[2]);
    expect(line(2).getAttribute("aria-selected")).toBe("true");
    expect(reader().hidden).toBe(false);
    expect(line(2).textContent).toContain(third.split("garden")[0].trim());
  });

  it("say how many of them are included when there are too many", async () => {
    invoke.mockImplementation(async (command: keyof typeof core, args: never) => {
      const result = core[command](args);
      return command === "query_concordance_collocations_command" ? { ...result, totalCandidates: 20_431, associationCandidates: 20_431 } : result;
    });
    await set("Window", "4");
    expect(note()).toMatch(/^The first \d+ of 20,431 collocates are included\./);
  });
});

describe("the dispersion", () => {
  const table = (): string[][] => all(".dispersion-table tbody tr").map((row) => [...row.children].map((cell) => cell.textContent!));

  beforeEach(async () => {
    await search("garden");
    await open("Dispersion");
  });

  it("has a dot for each text with the query, and the median of all the texts", () => {
    expect(one(".dispersion-lead").textContent).toContain("Occurrences, one dot per text that contains the query.");
    expect(all(".search-dots circle")).toHaveLength(4);
    expect(words(".corpus-word")).toEqual(["Reports", "Letters"]);
    expect(all("text").map((each) => each.textContent)).toEqual(expect.arrayContaining(["0 of 4 texts", "4 of 4 texts", "Occurrences"]));
    const rates = [1, 2, 3].map((rate) => ({ rate }) as never);
    expect(medianOf({ name: "", rates, texts: 3 }, ({ rate }) => rate)).toBe(2);
    expect(medianOf({ name: "", rates, texts: 4 }, ({ rate }) => rate)).toBe(1.5);
    expect(medianOf({ name: "", rates, texts: 5 }, ({ rate }) => rate)).toBe(1);
    expect(medianOf({ name: "", rates, texts: 6 }, ({ rate }) => rate)).toBe(0.5);
    expect(medianOf({ name: "", rates, texts: 9 }, ({ rate }) => rate)).toBe(0);
  });

  it("is also a table, ordered by any heading", async () => {
    await click(named("Table"));
    expect(words(".dispersion-table thead th")).toEqual(["Text", "Subcorpus", "Occurrences", "Tokens", "Share of occurrences"]);
    const expected = known.filter(({ words: list }) => list.includes("garden")).map((text) => {
      const hits = count("garden", [text]);
      return [text.path.split("/")[1], "Letters", String(hits), String(text.words.length), `${(hits / 26 * 100).toFixed(1)}%`];
    });
    expect(table()).toEqual([...expected].sort((one_, other) => Number(other[2]) - Number(one_[2])));
    for (const [column, name] of ["title", "subcorpus", "occurrences", "tokens", "share"].entries()) {
      for (let turn = 0; turn < 2; turn += 1) {
        await click(one(`[data-order='${name}']`));
        const sort = one(`[data-order='${name}']`).closest("th")!.getAttribute("aria-sort");
        const values = table().map((row) => row[column]);
        const sorted = [...values].sort((one_, other) => column < 2 ? one_.localeCompare(other) : parseFloat(one_) - parseFloat(other));
        expect(values).toEqual(sort === "ascending" ? sorted : sorted.reverse());
      }
    }
    expect(one(".dispersion-note").textContent).toBe("4 texts do not contain the query.");
    await set("Rate", "1000000");
    expect(words(".dispersion-table thead th")[4]).toBe("Per million");
    await click(one("[data-order='rate']"));
    const rates = table().map((row) => parseFloat(row[4].replaceAll(",", "")));
    expect(rates).toEqual([...rates].sort((one_, other) => other - one_));
    // Without a rate, the table goes back to the order of its occurrences.
    await set("Rate", "none");
    expect(one("[data-order='occurrences']").closest("th")!.getAttribute("aria-sort")).toBe("descending");
    expect(all("[data-order='rate']")).toHaveLength(0);
  });

  it("opens a text at its first occurrence", async () => {
    await click(named("Table"));
    const title = one("[data-text='2'] button");
    title.focus();
    await click(title);
    expect(one("h2", reader()).textContent).toBe("second.txt");
    const before = one("mark.is-here", reader()).previousSibling?.textContent ?? "";
    expect(before.includes("garden")).toBe(false);
    expect(one("article", reader()).querySelector("mark")!.classList).toContain("is-here");
    one("[aria-label='Close the text']").focus();
    await click(one("[aria-label='Close the text']"));
    expect(document.activeElement).toBe(title);
  });
});

describe("the saved figures", () => {
  it("are those of the strip, the collocates and the dispersion", async () => {
    await search("garden");
    await click(one("[aria-label='Save SVG: positions in the corpus']"));
    await open("Collocates");
    await click(one("[aria-label='Save SVG: collocates']"));
    await open("Dispersion");
    await click(one("[aria-label='Save SVG: dispersion']"));
    expect(saveSvgFile.mock.calls.map(([name]) => name)).toEqual([
      "positions-of-garden-in-corpus-order.svg", "collocates-of-garden.svg", "dispersion-of-garden.svg",
    ]);
  });
});

describe("a number with decimals", () => {
  it("has a minus below zero, and no sign when it is written as nought", () => {
    expect([decimal(-1234.5, 1), decimal(-0.004, 2), decimal(-0, 0), decimal(3, 2)]).toEqual(["−1,234.5", "0.00", "0", "3.00"]);
  });
});

describe("the text of a line", () => {
  const row = {
    documentIndex: 0, sourcePath: "", displayName: "", tokenIndex: 4, nodeTokenLength: 1, node: "the",
    leftContext: ["He", "said", "the", "a"], leftText: "“He\n said, the (a) ", rightContext: ["the", "end"], rightText: " the, end.",
  };
  const style = { keys: [], filter: null, caseSensitive: false, words: 0 };

  it("keeps what stands between the words, and is cut at whole words", () => {
    const text = (side: "left" | "right", change = {}) => contextPieces(side, row, { ...style, ...change }).map((piece) => piece.text).join("");
    expect(text("left")).toBe("“He said, the (a) ");
    expect(text("left", { words: 3 })).toBe("said, the (a) ");
    expect(text("right", { words: 1 })).toBe(" the");
    expect(text("right", { words: 5 })).toBe(" the, end.");
  });

  it("marks the word that filters the lines only within its window and its side", () => {
    const filter = { word: "THE", side: "left", window: 2, as: "collocate" } as const;
    const marked = (side: "left" | "right", change = {}) =>
      contextPieces(side, row, { ...style, filter: { ...filter, ...change } }).filter(({ role }) => role === "filter").map(({ text }) => text);
    expect(marked("left")).toEqual(["the"]);
    expect(marked("left", { window: 1 })).toEqual([]);
    expect(marked("right")).toEqual([]);
    expect(marked("right", { side: "both" })).toEqual(["the"]);
  });

  it("takes the kinds of apostrophe and of accented letter as one, and capitals only when they are told apart", () => {
    const marked = (token: string, word: string, caseSensitive: boolean): boolean => {
      const own = { ...row, rightContext: [token], rightText: ` ${token}` };
      return contextPieces("right", own, { ...style, caseSensitive, filter: { word, side: "right", window: 1, as: "neighbour" } })
        .some(({ role, text }) => role === "filter" && text === token);
    };
    for (const token of ["Don't", "Don’t", "Don‘t", "Donʼt", "Don＇t"]) {
      expect([marked(token, "don’t", false), marked(token, "Don't", true), marked(token, "don't", true)]).toEqual([true, true, false]);
      expect(markOccurrences(`I ${token} go`, ["I", token, "go"], ["don't"], false).find((part) => part.marked)?.text).toBe(token);
    }
    expect(marked("Cafe\u0301", "Café", true)).toBe(true);
  });

  it("is written as text, whatever it holds", async () => {
    const markup = "<img src=x onerror=alert(1)>";
    invoke.mockImplementation(async (command: keyof typeof core, args: never) => {
      const result = core[command](args);
      if (command !== "search_concordance_command") return result;
      const answered = result as ConcordanceResult;
      return { ...answered, rows: answered.rows!.map((each) => ({ ...each, node: markup, nodeText: markup, rightContext: [markup], rightText: ` ${markup}` })) };
    });
    await search("garden");
    expect(all("img")).toHaveLength(0);
    expect(line(0).textContent).toContain(`${markup} ${markup}`);
  });

  it("finds the other occurrences of a phrase across what separates their words", () => {
    expect(markOccurrences("Sort of. A sort, of sort of", ["Sort", "of", "A", "sort", "of", "sort", "of"], ["sort", "of"], false)
      .filter(({ marked }) => marked).map(({ text }) => text)).toEqual(["Sort of", "sort, of", "sort of"]);
  });
});

describe("the pages of the lines", () => {
  it("are asked for as they come into view, and those that were passed over are not", async () => {
    const waiting = new Map<number, () => void>();
    const ask = vi.fn((offset: number) => new Promise<ConcordanceResult>((resolve) => {
      waiting.set(offset, () => resolve({ offset, totalHits: 1000, rows: Array.from({ length: 10 }, () => ({})) } as unknown as ConcordanceResult));
    }));
    const release = async (offset: number): Promise<void> => {
      waiting.get(offset)!();
      await settle();
    };
    const arrived = vi.fn();
    const pages = new LinePages({ size: 10, ask, arrived, failed: vi.fn() });
    pages.want(0, 5);
    await release(0);
    pages.want(0, 5);
    expect(ask.mock.calls.flat()).toEqual([0, 10]);
    pages.want(300, 305);
    pages.want(990, 1000);
    expect(ask.mock.calls.flat()).toEqual([0, 10, 300]);
    await release(10);
    expect(ask.mock.calls.flat()).toEqual([0, 10, 300, 990]);
    await release(300);
    expect(ask.mock.calls.flat()).toEqual([0, 10, 300, 990, 980]);
    expect(arrived.mock.calls).toEqual([[0, 10], [10, 20], [300, 310]]);
    pages.close();
    await release(990);
    expect(arrived).toHaveBeenCalledTimes(3);
  });
});
