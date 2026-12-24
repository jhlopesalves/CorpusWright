import assert from "node:assert/strict";
import test from "node:test";
import { subcorpora, sourceLabels } from "../src/features/prepare/screen/folders.ts";
import { coverage, replacements, type Decisions } from "../src/features/prepare/screen/ranges.ts";

test("shared folders, loose texts and duplicate names follow analysis grouping", () => {
  const names = (...paths: string[]) => [...subcorpora(paths).values()].map(group => group.name);
  for (const base of ["/", "/home/ana/texts/", "C:\\", "\\\\?\\C:\\Users\\Ana\\", "\\\\?\\UNC\\server\\share\\"]) {
    const path = (s: string) => base + (base.startsWith("/") ? s : s.replaceAll("/", "\\"));
    assert.deepEqual(names(path("one/spoken/a"), path("two/written/a")), ["one", "two"]);
    assert.deepEqual(names(path("shared/one/a"), path("shared/two/x/a")), ["one", "two"]);
    assert.deepEqual(names(path("spoken/a"), path("b")), ["spoken", ""]);
    assert.deepEqual(names(path("corpus/a"), path("corpus/b")), []);
  }
  assert.deepEqual(names(), []);
  assert.deepEqual(names("/home/a"), []);
  assert.deepEqual(names("/home/ana/a", "/media/b"), ["home", "media"]);
  assert.deepEqual(names("/a\\b/a", "/a\\c/b"), ["a\\b", "a\\c"]);
  assert.deepEqual(names("\\\\?\\C:\\one\\a", "\\\\?\\D:\\one\\b"), ["one", "one"]);
  assert.deepEqual(names("C:\\a", "D:\\b", "D:\\one\\a"), ["", "one"]);
  assert.deepEqual(names("\\\\server\\one\\a\\x", "\\\\server\\two\\b\\y"), ["a", "b"]);
});

test("coverage uses original paths and all places, including repeated places per text", () => {
  const paths = ["a", "b"];
  const item = { places: [{ text: 0, start: 2, end: 5 }, { text: 1, start: 3, end: 6 }] };
  const saved: Decisions = new Map();
  assert.deepEqual(coverage(item, paths, saved), { all: false, some: false, texts: 0 });
  saved.set("a", [{ start: 0, end: 7 }]);
  assert.deepEqual(coverage(item, paths, saved), { all: false, some: true, texts: 1 });
  saved.set("b", [{ start: 3, end: 6 }]);
  assert.deepEqual(coverage(item, paths, saved), { all: true, some: true, texts: 2 });
  item.places.push({ text: 1, start: 10, end: 12 });
  assert.deepEqual(coverage(item, paths, saved), { all: false, some: true, texts: 1 });
});

test("retaining preserves overlapping decisions and unrelated saved intervals after a rescan", () => {
  const left = { places: [{ text: 0, start: 2, end: 5 }] };
  const right = { places: [{ text: 0, start: 4, end: 7 }] };
  const saved: Decisions = new Map([["a", [{ start: 0, end: 1 }, { start: 15, end: 20 }]]]);
  const items = [left, right];
  const change = (item: typeof left, exclude: boolean) => {
    const result = replacements(["a", "b"], saved, items, new Set([item]), exclude);
    assert.equal(result.length, 1);
    saved.set(result[0].sourcePath, result[0].ranges);
  };
  change(left, true);
  change(right, true);
  change(left, false);
  assert.deepEqual(saved.get("a"), [{ start: 0, end: 1 }, { start: 4, end: 7 }, { start: 15, end: 20 }]);
});

test("duplicate names keep their distinguishing folder suffix", () => {
  assert.deepEqual([...sourceLabels(["/project/a/x.txt", "/project/b/x.txt", "/project/b/y.txt"]).values()], ["a/x.txt", "b/x.txt", "y.txt"]);
});
