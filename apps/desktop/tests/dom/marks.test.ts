import { describe, expect, it } from "vitest";
import { chosenMark, textRadius, textsBeside, wordMark, wordsBeside, type Dot } from "../../src/features/analyse/marks";
import { drawDispersion, type TextGroup } from "../../src/features/analyse/search/dispersion-figure";

const row = (count: number, x = 40, radius = 7): Dot[] =>
  Array.from({ length: count }, (_, index) => ({ x, radius, name: `text ${index}` }));

describe("the points of the figures", () => {
  it("give a text an area in proportion to its tokens", () => {
    expect(textRadius(16_000) ** 2 / textRadius(4_000) ** 2).toBeCloseTo(4);
    expect(textRadius(1)).toBe(2.6);
    expect(textRadius(1_000_000)).toBe(11);
  });

  it("set texts with the same value side by side, with one scale for all the rows", () => {
    const { shrink, offsets } = textsBeside([row(5), row(1)], 30);
    expect(shrink).toBeLessThan(1);
    expect(offsets[1]).toEqual([0]);
    const places = [...offsets[0]].sort((one, other) => one - other);
    places.slice(1).forEach((place, index) => expect(place - places[index]).toBeGreaterThan(7 * shrink));
    places.forEach((place) => expect(Math.abs(place)).toBeLessThanOrEqual(30 - 7 * shrink + 1e-9));
  });

  it("let a full row overlap without touching the others", () => {
    const { shrink, offsets } = textsBeside([row(60), row(3)], 34);
    const places = [...offsets[1]].sort((one, other) => one - other);
    places.slice(1).forEach((place, index) => expect(place - places[index]).toBeCloseTo(2 * 7 * shrink * 0.92));
    expect(Math.max(...offsets[0].map(Math.abs))).toBeLessThanOrEqual(34);
  });

  it("keep thousands of texts inside their row, always in the same places", () => {
    const crowd = textsBeside([row(5_000)], 30);
    expect(crowd.offsets[0]).toHaveLength(5_000);
    expect(Math.max(...crowd.offsets[0].map(Math.abs))).toBeLessThanOrEqual(30);
    expect(textsBeside([row(5_000)], 30)).toEqual(crowd);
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

  it("do not cover each other in Dispersion when there is room", () => {
    const rates = Array.from({ length: 6 }, (_, id) => ({
      id, title: `text ${id}`, subcorpus: "Letters", occurrences: 1, tokens: 10_000, rate: 1 / 10_000, share: 1 / 6,
    }));
    const groups: TextGroup[] = [{ name: "Letters", rates, texts: 8 }];
    const { points, ids } = drawDispersion(groups, "none", { width: 900, scale: 1 });
    const places = points.map(({ y }) => y).sort((one, other) => one - other);
    expect([...ids].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    places.slice(1).forEach((place, index) => expect(place - places[index]).toBeGreaterThan(6));
  });
});
