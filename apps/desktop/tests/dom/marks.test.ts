import { describe, expect, it } from "vitest";
import { chosenMark, textMark, textPlace, wordMark, wordsBeside, type Dot } from "../../src/features/analyse/marks";
import { drawDispersion, type TextGroup } from "../../src/features/analyse/search/dispersion-figure";

const row = (count: number, x = 40, radius = 7): Dot[] =>
  Array.from({ length: count }, (_, index) => ({ x, radius, name: `text ${index}` }));

describe("the points of the figures", () => {
  it("give every text the same dot, always in the same place of its row", () => {
    expect(textMark(3, 4).getAttribute("r")).toBe(textMark("50%", 20).getAttribute("r"));
    expect(textPlace("letter 1", 20, 72)).toEqual(textPlace("letter 1", 20, 72));
    expect(textPlace("letter 1", 0, 72).across).toBeCloseTo(0);
  });

  it("keep a text near its own number and inside its row", () => {
    const places = Array.from({ length: 5_000 }, (_, index) => textPlace(`text ${index}`, 20, 72));
    expect(Math.max(...places.map(({ across }) => Math.abs(across)))).toBeLessThan(10);
    expect(Math.max(...places.map(({ down }) => Math.abs(down)))).toBeLessThan(36);
  });

  it("set words beside each other when there is room, and inside the row when there is not", () => {
    const places = [...wordsBeside(row(3, 40, 4), 30)].sort((one, other) => one - other);
    places.slice(1).forEach((place, index) => expect(place - places[index]).toBeGreaterThanOrEqual(8 - 1e-9));
    expect(Math.max(...wordsBeside(row(5_000), 30).map(Math.abs))).toBeLessThanOrEqual(30);
    expect(wordsBeside([], 20)).toEqual([]);
  });

  it("have two strengths for words, and a ring for the chosen one", () => {
    expect(wordMark(1, 2, true, 1.8, "a").getAttribute("class")).toBe("mark-word is-pale a");
    expect(wordMark(1, 2, false, 2.6).getAttribute("class")).toBe("mark-word");
    const [ring, name] = chosenMark(190, 20, "garden", 2.6, 200, 60);
    expect(ring.getAttribute("class")).toBe("mark-ring");
    expect(name.getAttribute("text-anchor")).toBe("end");
    expect(name.textContent).toBe("garden");
    const anchor = (x: number, left: boolean): string | null => chosenMark(x, 20, "garden", 2.6, 200, 60, left)[1].getAttribute("text-anchor");
    expect([anchor(100, false), anchor(100, true), anchor(40, true)]).toEqual(["start", "end", "start"]);
  });

  it("spread the texts with the same count in Dispersion, and leave a rate in its place", () => {
    const rates = Array.from({ length: 6 }, (_, id) => ({
      id, title: `text ${id}`, subcorpus: "Letters", occurrences: 1, tokens: 10_000, rate: 1 / 10_000, share: 1 / 6,
    }));
    const groups: TextGroup[] = [{ name: "Letters", rates, texts: 8 }];
    const across = (per: "none" | "10000"): number => new Set(drawDispersion(groups, per, { width: 900, scale: 1 }).points.map(({ x }) => x.toFixed(4))).size;
    expect(across("none")).toBe(6);
    expect(across("10000")).toBe(1);
  });
});
