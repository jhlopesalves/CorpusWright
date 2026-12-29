/** Decisions that a page notes until the project has them, for the page after it. */
import { beforeEach, expect, it, vi } from "vitest";

const SETTINGS = "save_prepare_settings_command";
const EXCLUSIONS = "replace_prepare_exclusions_command";

let leave = () => {};

/** The page before goes away, and another one has the storage it leaves. */
async function page() {
  leave();
  vi.resetModules();
  const listen = vi.spyOn(window, "addEventListener").mockImplementation((_, listener) => { leave = listener as () => void; });
  const journal = await import("../../src/browser-app/journal");
  listen.mockRestore();
  return journal;
}

beforeEach(() => { localStorage.clear(); leave = () => {}; });

it("gives the next page what was not stored, in its order", async () => {
  const first = await page();
  const stored = first.note("one", SETTINGS, () => ({ cleaningConfig: "a" }));
  first.note("one", EXCLUSIONS, () => ({ exclusions: 1 }));
  first.note("one", EXCLUSIONS, () => ({ exclusions: 2 }));
  first.note("two", EXCLUSIONS, () => ({ exclusions: 3 }));
  stored();

  const second = await page();
  expect(second.unfinished("one")).toEqual([
    { command: EXCLUSIONS, args: { exclusions: 1 } }, { command: EXCLUSIONS, args: { exclusions: 2 } },
  ]);
  second.forget("one");
  expect((await page()).unfinished("one")).toEqual([]);
  expect((await page()).unfinished("two")).toHaveLength(1);
});

it("keeps only the last settings", async () => {
  const first = await page();
  const before = first.note("one", SETTINGS, () => ({ cleaningConfig: "a" }));
  first.note("one", EXCLUSIONS, () => ({}));
  first.note("one", SETTINGS, () => ({ cleaningConfig: "b" }));
  before();
  expect((await page()).unfinished("one").map(({ args }) => args)).toEqual([{}, { cleaningConfig: "b" }]);
});

it("keeps a decision that the project has while the storage refuses the project", async () => {
  const first = await page();
  first.storageSaid({ status: "failed", refused: ["one"], erased: [] });
  first.note("one", SETTINGS, () => ({ cleaningConfig: "a" }))();
  expect((await page()).unfinished("one")).toHaveLength(1);
  first.storageSaid({ status: "kept", refused: [], erased: [] });
  expect((await page()).unfinished("one")).toEqual([]);
  expect(localStorage.length).toBe(0);
});

it("leaves nothing of a project that the browser no longer has", async () => {
  const first = await page();
  first.note("one", SETTINGS, () => ({}));
  first.note("two", SETTINGS, () => ({}));
  localStorage.setItem("another", "1");
  const second = await page();
  second.leaveOnly(["two"]);
  expect(second.unfinished("one")).toEqual([]);
  expect(second.unfinished("two")).toHaveLength(1);
  expect(localStorage.getItem("another")).toBe("1");
});

it("leaves out what it cannot read", async () => {
  localStorage.setItem("corpuswright-unfinished-one", "{");
  expect((await page()).unfinished("one")).toEqual([]);
});

it("goes on without a storage of its own", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  const first = await page();
  const stored = first.note("one", SETTINGS, () => ({}));
  expect(leave).not.toThrow();
  expect(stored).not.toThrow();
});
