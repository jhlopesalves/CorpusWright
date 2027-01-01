import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AnnotationScreenState } from "../../src/features/analyse/annotation/control";
import { TextChoice } from "../../src/features/analyse/scope/choice";
import { WordsScreen, type WordsScreenState } from "../../src/features/analyse/words/screen";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { knownAnswers } from "../known-corpus";
import { knownTexts, numbered } from "../known-texts";
import { ANNOTATION, STEMS, STOPWORDS } from "../known-words";
import { plainCore } from "../plain-core";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../src/app/system-ipc", () => ({ invoke, listen: vi.fn() }));

const core = plainCore(numbered(knownTexts), { stems: STEMS, annotation: ANNOTATION, stopwords: STOPWORDS });
const config = createDefaultCleaningConfig();
const { overview, groups } = knownAnswers;
const actions = { build: vi.fn(), openPrepare: vi.fn(), search: vi.fn(), annotate: vi.fn() };
const ready: AnnotationScreenState = { kind: "ready" };
let choice: TextChoice;
let root: HTMLElement;
let screen: WordsScreen;
let state: WordsScreenState;
/** Answers that wait to be let go, by command. */
let held: Map<string, Array<() => void>>;

const all = <E extends HTMLElement = HTMLElement>(selector: string, from: ParentNode = root): E[] =>
  [...from.querySelectorAll<E>(selector)];
const one = <E extends HTMLElement = HTMLElement>(selector: string, from: ParentNode = root): E => {
  const found = from.querySelector<E>(selector);
  if (!found) throw new Error(`${selector} is missing`);
  return found;
};
const words = (selector: string, from: ParentNode = root): string[] => all(selector, from).map((element) => element.textContent ?? "");
const named = (label: string): HTMLButtonElement => {
  const found = all<HTMLButtonElement>("button").find((each) => each.textContent === label);
  if (!found) throw new Error(`No button ${label}`);
  return found;
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve));
};
const press = (target: Element, key: string): void => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
};
const open = async (tab: string): Promise<void> => {
  named(tab).click();
  await settle();
};
const field = (): HTMLInputElement => one<HTMLInputElement>(".ask-query");
const write = async (text: string): Promise<void> => {
  field().value = text;
  field().dispatchEvent(new Event("input", { bubbles: true }));
  one("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
};
const control = (label: string): HTMLInputElement | HTMLSelectElement => {
  const found = all(".view-tools > label").find((each) => !each.hidden
    && (each.textContent!.startsWith(label) || each.querySelector(`[aria-label='${label}']`)));
  if (!found) throw new Error(`No control ${label}`);
  return one<HTMLSelectElement>("select, input", found);
};
const set = async (label: string, value: string): Promise<void> => {
  const target = control(label);
  target.value = value;
  target.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
};
const controls = (): string[] => all(".view-tools > label").filter((each) => !each.hidden)
  .map((each) => each.querySelector("select")?.getAttribute("aria-label") ?? each.firstElementChild!.tagName === "INPUT"
    ? each.querySelector("select")?.getAttribute("aria-label") ?? each.textContent!
    : each.firstElementChild!.textContent!);
const answer = (): string => one(".ask-answer").firstChild?.textContent ?? "";
const small = (): string => root.querySelector(".ask-answer small")?.textContent ?? "";
const listed = (): string[] => words(".words-table tr[data-word] .words-word");
const row = (word: string): HTMLElement => one(`tr[data-word='${word}']`);
const cells = (word: string): string[] => all(":scope > td", row(word)).map((cell) => cell.textContent!);
const headings = (): string[] => words(".words-table thead th");
const asked = (command: string) => invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const render = async (change: Partial<WordsScreenState> = {}): Promise<void> => {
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
  held.set(command, []);
  return async () => {
    const waiting = held.get(command)!;
    held.delete(command);
    waiting.forEach((release) => release());
    await settle();
  };
};

beforeEach(async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  Object.values(actions).forEach((action) => action.mockReset());
  held = new Map();
  invoke.mockReset().mockImplementation(async (command: keyof typeof core, args: never) => {
    const waiting = held.get(command);
    if (waiting) await new Promise<void>((resolve) => waiting.push(resolve));
    return core[command](args);
  });
  choice = new TextChoice();
  choice.receive(groups, overview.documentCount);
  document.body.innerHTML = '<section class="corpus-view words-view"></section>';
  root = one(".words-view", document);
  screen = new WordsScreen(root, actions);
  state = {
    overview, config, stale: false, building: false, progress: null, notice: null, run: 1,
    build: { config, corpusVersion: 1, language: "en", ask: (question) => question() },
    scope: choice.scope, subcorpora: choice.subcorpora, annotation: ready, languages: ["en"],
  };
  await render();
});

const GROUPS = "Occurrences by subcorpusLine: expected from the tokens";

afterEach(() => {
  document.body.replaceChildren();
});

it("opens a row with the texts, the language and the kind of token of its list", async () => {
  await choose(() => choice.chooseSubcorpus(1));
  await open("Stems");
  const list = asked("query_frequency_list_command").at(-1) as { query: Record<string, unknown> };
  one("tr[data-word='garden'] button").click();
  await settle();
  const { selection, language, tokenClass } = list.query;
  for (const command of ["query_term_forms_command", "query_term_top_documents_command"]) {
    expect(asked(command).at(-1)).toMatchObject({ query: { selection, row: { unit: "stem", token: "garden", language, tokenClass } } });
  }
});

it("exports both dispersion columns with matching headers in every Words list", async () => {
  for (const tab of ["Types", "Stems", "Lemmas", "Parts of speech"]) {
    await open(tab);
    const source = screen.exportSource()!;
    const options = {kind:"data" as const,format:"xlsx" as const,rows:"all",context:10,seed:1,columns:new Set(["dp","texts","subs"])};
    const result = await source.read(options,new AbortController().signal);
    const index = result.columns.indexOf("dp");
    expect(index).toBeGreaterThan(0);
    expect(result.columns[index + 1]).toBe("random_dp");
    expect(result.rows.every(row=>row.length===result.columns.length)).toBe(true);
    expect(result.rows[0][index+1]).toBeGreaterThanOrEqual(0);
  }
});

describe("the list of types", () => {
  it("has the numbers that the texts were made with", () => {
    const tokens = knownTexts.flatMap((text) => text.words);
    const the = tokens.filter((word) => word === "the").length;
    expect(answer()).toBe(`${new Set(tokens.filter((word) => /^\p{L}/u.test(word))).size} alphabetic types.`);
    expect(small()).toBe("");
    expect(headings()).toEqual(["Type", "Frequency", "Texts", "DP (random mean)", GROUPS]);
    expect(listed()[0]).toBe("the");
    expect(cells("the")).toEqual(["the", String(the), "8 of 8", "0.00 (0.07)", ""]);
    const dear = tokens.filter((word) => word === "dear").length;
    expect(dear).toBe(52);
    // "dear" is only in the letters: 52 of their 520 tokens.
    expect(cells("dear")).toEqual(["dear", "52", "4 of 8", "0.74 (0.14)", ""]);
    expect(one("[title]", row("dear")).title)
      .toBe("Reports: 0 occurrences, 38 expected, 1,480 tokens\nLetters: 52 occurrences, 14 expected, 520 tokens");
    // Each bar is as high as its occurrences, and its line as high as those that its tokens would give it.
    const bars = all(".words-groups rect", row("dear")).map((bar) => Number(bar.getAttribute("height")));
    const lines = all(".words-groups line", row("dear")).map((line) => 26 - Number(line.getAttribute("y1")));
    expect(bars).toEqual([0, 24]);
    expect(lines.map((height) => height / 24 * 52)).toEqual([expect.closeTo(52 * 1480 / 2000), expect.closeTo(52 * 520 / 2000)]);
    expect(cells("almanac")).toEqual(["almanac", "1", "1 of 8", "0.95 (0.82)", ""]);
  });

  it("is limited by the field, the match, the minimum, what it includes and the stopwords", async () => {
    expect(controls()).toEqual(["Match", "Include", "Minimum frequency", "Rate", "Hide stopwords"]);
    await write("ga");
    expect(listed()).toEqual(["gate", "garden"]);
    expect(answer()).toBe("2 alphabetic types.");
    await set("Match", "startsWith");
    await write("gar");
    expect(answer()).toBe("1 alphabetic type.");
    await set("Match", "exact");
    expect(answer()).toBe("No alphabetic types match these filters.");
    await set("Match", "regex");
    await write("^(gate|path)$");
    expect([...listed()].sort()).toEqual(["gate", "path"]);
    await write("(");
    expect(answer()).toBe("Invalid regular expression.");
    expect(listed()).toEqual([]);

    await write("");
    await set("Match", "contains");
    await set("Minimum frequency", "100");
    expect(listed()).toEqual(["the"]);
    control("Hide stopwords").click();
    await settle();
    expect(answer()).toBe("No alphabetic types match these filters.");
    await set("Minimum frequency", "0");
    expect(control("Minimum frequency").value).toBe("1");
    expect(listed()).not.toContain("the");
    await set("Include", "all");
    expect(answer()).toMatch(/^\d+ types\.$/);
    expect(listed()).toContain("1950");
  });

  it("has no rate until one is chosen, and adds it to the occurrences without asking again", async () => {
    const before = invoke.mock.calls.length;
    expect(one(".words-list").textContent).not.toMatch(/per (million|10)/i);
    expect(one("[title]", row("dear")).title).not.toContain("per ");
    await set("Rate", "10000");
    expect(headings().slice(1, 3)).toEqual(["Frequency", "Per 10,000"]);
    expect(cells("dear").slice(1, 3)).toEqual(["52", "260"]);
    expect(one("[title]", row("dear")).title).toContain("Letters: 52 occurrences, 14 expected, 520 tokens, 1,000 per 10,000");
    expect(invoke.mock.calls.length).toBe(before);
  });

  it("is ordered by its headings, either way", async () => {
    const sorts = (): Array<string | null> => all(".words-table thead th").map((each) => each.getAttribute("aria-sort"));
    expect(sorts()).toEqual(["none", "descending", "none", "none", null]);
    const heading = named("Type");
    heading.focus();
    heading.click();
    await settle();
    expect(sorts()[0]).toBe("ascending");
    expect(listed()).toEqual([...listed()].sort());
    // The heading is drawn again with the list, and keeps the focus.
    expect(document.activeElement!.textContent).toBe("Type");
    named("Type").click();
    await settle();
    expect(listed()).toEqual([...listed()].sort().reverse());
    named("DP (random mean)").click();
    await settle();
    expect(listed()[0]).toBe("the");
    named("Texts").click();
    await settle();
    expect(sorts()[2]).toBe("descending");
  });

  it("tells capitals apart with Aa, and opens Search with the type and that choice", async () => {
    const aa = named("Aa");
    expect(aa.getAttribute("aria-label")).toBe("Case-sensitive");
    row("dear").click();
    expect(actions.search).toHaveBeenLastCalledWith("dear", false);
    aa.click();
    await settle();
    expect(aa.getAttribute("aria-pressed")).toBe("true");
    expect(asked("query_frequency_list_command").at(-1)).toMatchObject({ query: { caseFold: false } });
    one<HTMLElement>(".words-word", row("dear")).click();
    expect(actions.search).toHaveBeenLastCalledWith("dear", true);
  });
});

describe("a long list", () => {
  const many = Array.from({ length: 250 }, (_, index) => `word${String(index).padStart(3, "0")}`);

  beforeEach(async () => {
    const long = plainCore([{ path: "A/one.txt", words: many }, { path: "B/two.txt", words: many }]);
    invoke.mockImplementation(async (command: keyof typeof core, args: never) => long[command](args));
    await render({ run: 2 });
  });

  it("comes a hundred rows at a time, by the button or by scrolling", async () => {
    expect(listed()).toEqual(many.slice(0, 100));
    expect([answer(), small()]).toEqual(["250 alphabetic types.", "100 shown"]);
    const first = row("word000");
    named("Show 100 more").click();
    await settle();
    expect(listed()).toEqual(many.slice(0, 200));
    expect(row("word000")).toBe(first);
    expect(cells("word150").at(-1)).toBe("");
    expect(one(".words-groups", row("word150"))).toBeTruthy();
    root.dispatchEvent(new Event("scroll"));
    await settle();
    expect(listed()).toEqual(many);
    expect(small()).toBe("");
    expect(all(".words-more").every((button) => button.hidden)).toBe(true);
  });
});

describe("the tabs", () => {
  it("keep their order, their place, their open row and their controls", async () => {
    await open("Lemmas");
    expect(controls()).toEqual(["Match", "Part of speech", "Minimum frequency", "Rate", "Hide stopwords"]);
    named("Lemma").click();
    await settle();
    row("dear").click();
    await settle();
    root.scrollTop = 340;
    const detail = one(".words-detail");
    const before = invoke.mock.calls.length;
    await open("Parts of speech");
    expect(root.scrollTop).toBe(0);
    expect(controls()).toEqual(["Rate"]);
    expect(field().disabled).toBe(true);
    expect(field().placeholder).toBe("Parts of speech");
    expect(all(".ask-case").every((button) => button.hidden)).toBe(true);
    await open("Lemmas");
    expect(root.scrollTop).toBe(340);
    expect(one(".words-detail")).toBe(detail);
    expect(all(".words-table th")[0]!.getAttribute("aria-sort")).toBe("ascending");
    // Only the parts of speech were asked for in between.
    expect(invoke.mock.calls.slice(before).map(([name]) => name))
      .toEqual(["query_annotated_frequency_command", "query_annotated_group_frequencies_command"]);
  });

  it("have Aa for types and lemmas, and not for stems", async () => {
    expect(named("Aa").hidden).toBe(false);
    await open("Stems");
    expect(named("Aa").hidden).toBe(true);
    expect(controls()).toEqual(["Match", "Minimum frequency", "Rate", "Hide stopwords"]);
    expect(field().placeholder).toBe("Filter the stems");
  });

  it("are moved through with the arrows", async () => {
    named("Types").focus();
    press(named("Types"), "ArrowRight");
    await settle();
    expect(document.activeElement!.textContent).toBe("Lemmas");
    expect(named("Lemmas").getAttribute("aria-selected")).toBe("true");
    expect(named("Types").tabIndex).toBe(-1);
    press(named("Lemmas"), "End");
    expect(document.activeElement!.textContent).toBe("Parts of speech");
    press(named("Parts of speech"), "ArrowRight");
    expect(document.activeElement!.textContent).toBe("Types");
  });

  it("share the filter, which Parts of speech does not use, and nothing before the annotation", async () => {
    await write("gar");
    await render({ annotation: { kind: "missing" } });
    await open("Lemmas");
    expect(field().value).toBe("");
    await open("Types");
    expect(field().value).toBe("gar");
    await render({ annotation: ready });
    await open("Parts of speech");
    expect(field().value).toBe("");
    expect(asked("query_annotated_frequency_command").at(-1)).toMatchObject({ query: { query: "", minimumFrequency: 1 } });
    await open("Stems");
    expect(field().value).toBe("gar");
    expect(listed()).toEqual(["garden"]);
  });
});

describe("lemmas, stems and parts of speech", () => {
  it("name their method in the small line", async () => {
    await open("Lemmas");
    expect(answer()).toBe(`${new Set(Object.values(ANNOTATION).map(String)).size} lemmas.`);
    expect(small()).toBe("Automatic annotation: UDPipe, English EWT model. Each lemma is counted by part of speech. A contraction counts once in each of its parts.");
    await open("Stems");
    expect(small()).toBe("Snowball algorithm, English.");
    await open("Parts of speech");
    expect(small()).toBe("Automatic annotation: UDPipe, English EWT model. A contraction counts once in each of its parts.");
    await render({ languages: ["pt"] });
    expect(small()).toBe("Automatic annotation: UDPipe, Portuguese Bosque model. A contraction counts once in each of its parts.");
    await render({ languages: ["en", "pt", "fr"] });
    expect(small()).toBe("Automatic annotation: UDPipe, English EWT, Portuguese Bosque and French Sequoia models. A contraction counts once in each of its parts.");
  });

  it("open under their row with their forms and the texts with most occurrences", async () => {
    await open("Stems");
    row("letter").click();
    await settle();
    expect(row("letter").querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
    expect(one(".words-detail").previousElementSibling).toBe(row("letter"));
    expect(words(".words-detail h3")).toEqual(["Forms1", "Texts8"]);
    const forms = all(".words-form").map((form) => Number(one("small", form).textContent));
    const frequency = Number(one(".words-bar span", row("letter")).textContent);
    expect(forms.reduce((sum, value) => sum + value, 0)).toBe(frequency);
    expect(all(".words-texts tr")).toHaveLength(5);
    expect(words(".words-detail .corpus-lead")).toEqual(["The five texts with most occurrences, with their tokens."]);
    all(".words-form")[0]!.click();
    expect(actions.search).toHaveBeenLastCalledWith("letter", false);
    row("letter").click();
    expect(all(".words-detail")).toEqual([]);
    expect(row("letter").querySelector("button")!.getAttribute("aria-expanded")).toBe("false");
  });

  it("list the texts in the order of their occurrences, with their tokens", async () => {
    await open("Lemmas");
    row("dear").click();
    await settle();
    // Every tenth word of the letters, which have 160, 140, 120 and 100 tokens.
    expect(all(".words-texts tr").map((each) => words("td", each))).toEqual([
      ["fourth.txt", "16", "160 tokens"], ["third.txt", "14", "140 tokens"], ["second.txt", "12", "120 tokens"], ["first.txt", "10", "100 tokens"],
    ]);
    expect(words(".words-detail .corpus-lead")).toEqual(["Occurrences and tokens of each text."]);
    await set("Rate", "10000");
    expect(words(".words-texts tr:first-child td")).toEqual(["fourth.txt", "16", "160 tokens", "1,000"]);
    expect(words(".words-detail .corpus-lead")).toEqual(["Occurrences and tokens of each text, and the rate per 10,000."]);
  });

  it("go from a part of speech to its lemmas, and from a lemma to its own row", async () => {
    await open("Parts of speech");
    expect(listed()[0]).toBe("NounNOUN");
    row("NOUN").click();
    await settle();
    const nouns = Object.values(ANNOTATION).filter(([, upos]) => upos === "NOUN").length;
    expect(words(".words-detail h3")).toEqual([`Lemmas${nouns}`, "Texts8"]);
    expect(all(".words-form")).toHaveLength(24);
    const first = one("span", all(".words-form")[0]!).textContent!;
    all(".words-form")[0]!.click();
    await settle();
    expect(named("Lemmas").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(named("Lemmas"));
    expect(field().value).toBe(first);
    expect(control("Match").value).toBe("exact");
    expect(control("Part of speech").value).toBe("NOUN");
    expect(listed()).toEqual([first]);
    expect(cells(first)[1]).toBe("Noun");

    await open("Parts of speech");
    named("Full list").click();
    await settle();
    expect(field().value).toBe("");
    expect(control("Match").value).toBe("contains");
    expect(answer()).toBe(`${nouns} lemmas.`);
  });

  it("say how many forms are listed when there are more", async () => {
    const stems = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`run${String.fromCharCode(97 + index % 26)}${index}`, "run"]));
    const words30 = plainCore([{ path: "A/one.txt", words: Object.keys(stems) }, { path: "A/two.txt", words: ["run"] }], { stems });
    invoke.mockImplementation(async (command: keyof typeof core, args: never) => words30[command](args));
    await render({ run: 2 });
    await open("Stems");
    row("run").click();
    await settle();
    expect(words(".words-detail h3")).toEqual(["Forms31", "Texts2"]);
    expect(all(".words-form")).toHaveLength(24);
    expect(words(".words-detail .corpus-lead")[0]).toBe("The 24 most frequent are listed.");
  });

  it("say why a row cannot be opened", async () => {
    await open("Stems");
    invoke.mockRejectedValue("The analysis corpus is stale.");
    row("letter").click();
    await settle();
    expect(one(".words-detail [role='alert']").textContent).toBe("The analysis corpus is stale.");
  });
});

describe("the choice of texts", () => {
  it("gives the lists of those texts, without the occurrences by subcorpus", async () => {
    await choose(() => choice.chooseSubcorpus(1));
    expect(answer()).toMatch(/^\d+ alphabetic types in Letters\.$/);
    expect(headings()).toEqual(["Type", "Frequency", "Texts", "DP (random mean)"]);
    expect(cells("dear")).toEqual(["dear", "52", "4 of 4", "0.00 (0.09)"]);
    expect(listed()).not.toContain("council");
    await open("Stems");
    row("dear").click();
    await settle();
    expect(words(".words-detail h3")[1]).toBe("Texts4");
    await choose(() => choice.chooseTexts(new Set([0, 7])));
    expect(answer()).toMatch(/^\d+ stems in 2 texts\.$/);
    expect(all(".words-detail")).toEqual([]);
    await open("Types");
    expect(cells("the")[2]).toBe("2 of 2");
  });

  it("has no occurrences by subcorpus in a corpus without them, which can arrive after the list", async () => {
    await render({ subcorpora: [] });
    expect(headings()).not.toContain(GROUPS);
    await render({ subcorpora: choice.subcorpora });
    expect(headings()).toContain(GROUPS);
    expect(all(".words-groups rect", row("dear"))).toHaveLength(2);
  });
});

describe("answers", () => {
  it("says how many rows there are as soon as they arrive, however long the counts by subcorpus take", async () => {
    const release = hold("query_group_frequencies_command");
    await set("Minimum frequency", "2");
    const said = answer();
    expect(said).toMatch(/types\.$/);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(answer()).toBe(said);
    await release();
    expect(answer()).toBe(said);
  });

  it("that arrive late are thrown away", async () => {
    const release = hold("query_frequency_list_command");
    await write("gar");
    const kept = held.get("query_frequency_list_command")!;
    held.delete("query_frequency_list_command");
    await write("gate");
    expect(listed()).toEqual(["gate"]);
    held.set("query_frequency_list_command", kept);
    await release();
    expect(listed()).toEqual(["gate"]);
    expect(answer()).toBe("1 alphabetic type.");
  });

  it("that take long are said to be on their way, and the former list is not shown as the new", async () => {
    const release = hold("query_frequency_list_command");
    await write("gar");
    expect(one(".words-list").hasAttribute("aria-busy")).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 340));
    expect(answer()).toBe("Loading the list");
    expect(one(".words-list").getAttribute("aria-busy")).toBe("true");
    await release();
    expect(listed()).toEqual(["garden"]);
    expect(one(".words-list").hasAttribute("aria-busy")).toBe(false);
  });

  it("that fail are shown, and asked for again when the screen is opened", async () => {
    invoke.mockRejectedValueOnce("The analysis corpus is stale.");
    await write("gar");
    expect(answer()).toBe("The analysis corpus is stale.");
    expect(listed()).toEqual([]);
    await render();
    expect(answer()).toBe("The analysis corpus is stale.");
    screen.opened();
    await render();
    expect(listed()).toEqual(["garden"]);
  });
});

describe("the settings of the lists", () => {
  it("last from one build to the next, and not from one project to another", async () => {
    await write("gar");
    await set("Minimum frequency", "2");
    await set("Rate", "10000");
    await render({ building: true, overview: null });
    expect(one("h1").textContent).toBe("Building the analysis");
    await render({ building: false, overview: { ...overview }, run: 2 });
    expect(field().value).toBe("gar");
    expect(control("Minimum frequency").value).toBe("2");
    expect(control("Rate").value).toBe("10000");
    expect(listed()).toEqual(["garden"]);
    screen.reset();
    await render({ run: 3 });
    expect(field().value).toBe("");
    expect(control("Minimum frequency").value).toBe("1");
  });
});

describe("the states of the analysis", () => {
  it("are those of the Corpus screen", async () => {
    await render({ overview: null, config: null, notice: "Analysis build failed: no text" });
    expect(one("h1").textContent).toBe("Analysis not built");
    expect(one("[role='alert']").textContent).toBe("Analysis build failed: no text");
    named("Build analysis").click();
    named("Open Prepare").click();
    expect(actions.build).toHaveBeenCalledTimes(1);
    expect(actions.openPrepare).toHaveBeenCalledTimes(1);
    await render({ overview, config, notice: null, stale: true, run: 2 });
    expect(one(".corpus-stale").hidden).toBe(false);
    named("Rebuild analysis").click();
    expect(actions.build).toHaveBeenCalledTimes(2);
    expect(listed()[0]).toBe("the");
  });

  it("include an analysis without tokens", async () => {
    await render({ overview: { ...overview, totalTokens: 0 }, run: 2 });
    expect(one(".corpus-unbuilt [role='status']").textContent).toBe("The analysis has no tokens.");
  });
});

describe("the annotation", () => {
  const running = (change: Partial<Extract<AnnotationScreenState, { kind: "running" }>> = {}): AnnotationScreenState => ({
    kind: "running", cancelling: false, phase: "Annotating", filesDone: 3, filesTotal: 8,
    tokensDone: 760, tokensTotal: 2000, remaining: null, ...change,
  });
  const heading = (): string => one(".words-annotation h2").textContent!;
  const lead = (): string => one(".words-annotation .corpus-lead").textContent!;

  it("is offered with what it takes when the corpus has none", async () => {
    await render({ annotation: { kind: "missing" } });
    expect(listed()[0]).toBe("the");
    await open("Lemmas");
    expect(heading()).toBe("Corpus not annotated");
    expect(lead()).toBe("Lemmas and parts of speech come from automatic annotation, a separate step that takes longer than the analysis. The result is saved with the analysis.");
    expect(words(".words-annotation dl > div")).toEqual([
      "AnnotatorUDPipe", "ModelEnglish EWT, Universal Dependencies 2.1", "Texts8", "Tokens2,000",
    ]);
    expect(controls()).toEqual([]);
    expect(answer()).toBe("");
    expect(field().placeholder).toBe("Lemmas");
    expect(asked("query_annotated_frequency_command")).toEqual([]);
    named("Annotate corpus").click();
    expect(actions.annotate).toHaveBeenCalledTimes(1);
  });

  it("shows how far it has gone, with Cancel in its place, while the other lists go on", async () => {
    await open("Parts of speech");
    await render({ annotation: running({ phase: "LoadingModel" }) });
    expect(heading()).toBe("Annotating");
    expect(lead()).toBe("Loading the annotation model. The other lists and Search remain available.");
    const cancel = named("Cancel");
    cancel.focus();
    await render({ annotation: running() });
    expect(lead()).toBe("3 of 8 texts, 760 tokens. The other lists and Search remain available.");
    expect(one<HTMLProgressElement>("progress").value).toBeCloseTo(0.38);
    await render({ annotation: running({ filesDone: 4, tokensDone: 1000, remaining: 130_000 }) });
    expect(lead()).toBe("4 of 8 texts, 1,000 tokens. About 3 minutes left. The other lists and Search remain available.");
    await render({ annotation: running({ remaining: 20_000 }) });
    expect(lead()).toContain("Less than a minute left.");
    expect(named("Cancel")).toBe(cancel);
    expect(document.activeElement).toBe(cancel);
    cancel.click();
    expect(actions.annotate).toHaveBeenCalledTimes(1);
    expect(cancel.disabled).toBe(true);
    await render({ annotation: running({ cancelling: true }) });
    expect(cancel.disabled).toBe(true);

    await open("Types");
    expect(listed()[0]).toBe("the");
    await write("gar");
    expect(listed()).toEqual(["garden"]);
  });

  it("gives the list when it is ready, and the lists that were open stay", async () => {
    const types = one(".words-table");
    await render({ annotation: running() });
    await render({ annotation: ready, overview: { ...overview, annotationAvailable: true } });
    expect(one(".words-table")).toBe(types);
    await open("Lemmas");
    expect(listed().length).toBeGreaterThan(0);
  });

  it("is not listed when it is out of date, failed or was cancelled", async () => {
    await open("Lemmas");
    await render({ annotation: { kind: "stale" } });
    expect(heading()).toBe("Annotation out of date");
    expect(all(".words-table")).toEqual([]);
    expect(named("Annotate corpus")).toBeTruthy();
    await render({ annotation: { kind: "failed", message: "The disk is full." } });
    expect(heading()).toBe("Annotation failed");
    expect(one(".words-annotation [role='alert']").textContent).toBe("The disk is full.");
    expect(named("Annotate corpus")).toBeTruthy();
    await render({ annotation: { kind: "cancelled" } });
    expect(heading()).toBe("Annotation cancelled");
    expect(named("Annotate corpus")).toBeTruthy();
  });

  it("has no button for a language without a model", async () => {
    await open("Parts of speech");
    await render({ annotation: { kind: "unsupported", languages: ["de"] } });
    expect(heading()).toBe("No annotation model");
    expect(lead()).toBe("The annotator has no model for German.");
    expect(all(".words-annotation button")).toEqual([]);
  });

  it("is awaited while it is not known", async () => {
    await open("Lemmas");
    await render({ annotation: { kind: "unknown" } });
    expect(answer()).toBe("Loading the annotation");
    expect(one(".words-annotation").hidden).toBe(true);
  });
});
