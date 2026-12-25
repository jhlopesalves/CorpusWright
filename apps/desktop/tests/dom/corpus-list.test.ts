/** The page of corpora: what a row shows, and when the filters appear. */
import { beforeEach, expect, it, vi } from "vitest";
import type { Corpus } from "../../src/playground/catalogue";
import { CorpusList } from "../../src/playground/corpus-list";
import { NO_FILTERS, choose, type Listing } from "../../src/playground/listing";

function corpus(id: string, language: Corpus["language"], tokens: number, list?: Listing): Corpus {
  return {
    id, language, list, name: `Corpus ${id}`, version: "1.0.0", status: "ready", description: `Description of ${id}.`,
    changes: "None.", citation: "A citation.", source: { name: "A source", address: "https://example.org/" },
    licence: { name: "CC0", address: null }, package: { file: `${id}.zip`, bytes: 4_800_000, sha256: "" },
    analysis: {
      texts: 3, tokens, types: 2, notice: `${id}/NOTICE.txt`, credits: `${id}/texts.csv`,
      subcorpora: [{ name: "Letters", texts: 1, tokens: tokens - 10 }, { name: "Plays", texts: 2, tokens: 10 }],
      annotation: { file: `${id}/a.gz`, bytes: 1, sha256: "", uncompressedBytes: 1, notice: "ANNOTATION_NOTICE.txt" },
    },
  };
}
const written = (from: number, to: number): Listing =>
  ({ contents: "Crônicas.", medium: ["written"], period: { text: `${from} to ${to}`, years: [[from, to]] } });
const spoken: Listing =
  { contents: "Talk.", medium: ["spoken", "written"], period: { text: "1990 to 1995, 2010 to 2012", years: [[1990, 1995], [2010, 2012]] } };

const open = vi.fn();
let root: HTMLElement;
let list: CorpusList;
const text = (selector: string) => [...root.querySelectorAll(selector)].map(node => node.textContent);
const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
beforeEach(() => {
  document.body.innerHTML = "<div></div>";
  root = document.querySelector("div")!;
  open.mockClear();
  list = new CorpusList(root, { open, kept: async item => item.id === "a" });
});

it("shows a short list by language, without filters", () => {
  list.show([corpus("a", "pt", 2_501_106, written(1854, 1908)), corpus("b", "en", 4_926, spoken), corpus("c", "fr", 300_000)]);
  expect(text("h2")).toEqual(["English", "French", "Portuguese"]);
  expect(root.querySelector("form, nav")).toBeNull();
  expect(text(".corpus-item .corpus-tokens")).toEqual(["4,926", "0.3 million", "2.5 million"]);
  expect(text(".corpus-item .corpus-medium")[0]).toBe("Spoken and written");
  expect(text(".corpus-facts")).toEqual([
    "Spoken and written, 1990 to 1995, 2010 to 2012, 4,926 tokens", "0.3 million tokens", "Written, 1854 to 1908, 2.5 million tokens",
  ]);
  // A catalogue published before the list had columns.
  expect(text(".corpus-contents")[1]).toBe("Description of c.");
});

it("opens the details of a row, and the corpus only with its button", async () => {
  list.show([corpus("a", "pt", 100, written(1854, 1908))]);
  click(".corpus-contents");
  expect(root.querySelector(".corpus-name")!.getAttribute("aria-expanded")).toBe("true");
  expect(text(".corpus-details tr").at(-1)).toBe("Whole corpus3100");
  await vi.waitFor(() => expect(text("dd").at(-1)).toBe("4.8 MB, kept in this browser"));
  expect(open).not.toHaveBeenCalled();
  click(".corpus-name");
  expect(root.querySelector<HTMLElement>(".corpus-details")!.hidden).toBe(true);
  click("button[data-corpus]");
  expect(open).toHaveBeenCalledWith("a");
  list.focus("a");
  expect(document.activeElement).toBe(root.querySelector("button[data-corpus]"));
});

it("offers filters, languages and orders when there are many corpora", () => {
  const many = Array.from({ length: 13 }, (_, index) =>
    corpus(String.fromCharCode(97 + index), index < 9 ? "en" : "pt", 1000 * (index + 1), index % 2 ? spoken : written(1800 + index, 1900)));
  list.show(many);
  expect(root.querySelector("output")!.textContent).toBe("13 of 13 corpora");
  expect(text("nav button")).toEqual(["All languages13", "English9", "Portuguese4"]);
  click('[data-language="pt"]');
  expect(root.querySelector("output")!.textContent).toBe("4 of 13 corpora");
  expect(document.activeElement).toBe(root.querySelector('[data-language="pt"]'));
  click('[data-order="tokens"]');
  expect(text(".corpus-tokens")).toEqual(["13,000", "12,000", "11,000", "10,000"]);
  const search = root.querySelector<HTMLInputElement>("input")!;
  search.value = "nothing like this";
  search.dispatchEvent(new Event("input"));
  expect(text(".corpus-none")[0]).toContain("No corpus matches these filters.");
  click(".corpus-none button");
  expect(root.querySelector("output")!.textContent).toBe("13 of 13 corpora");
});

it("chooses by words without accents, medium and any part of the period", () => {
  const corpora = [corpus("a", "pt", 1, written(1854, 1908)), corpus("b", "en", 1, spoken), corpus("c", "fr", 1)];
  const ids = (filters: Partial<typeof NO_FILTERS>) => choose(corpora, { ...NO_FILTERS, ...filters }).map(item => item.id);
  expect(ids({ text: "cronicas letters" })).toEqual(["a"]);
  expect(ids({ text: "french" })).toEqual(["c"]);
  expect(ids({ medium: "written" })).toEqual(["a", "b"]);
  expect(ids({ period: "Since 2000" })).toEqual(["b"]);
  expect(ids({ period: "1900 to 1949" })).toEqual(["a"]);
  expect(ids({ period: "Before 1800" })).toEqual([]);
});
