import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Keeper } from "../../src/browser-app/keeper";
import { ProjectErased, StorageUnavailable } from "../../src/browser-app/storage";

const settings = "/projects/one/.corpuswright/prepare-settings.json";
const exclusions = "/projects/one/.corpuswright/prepare-exclusions.json";

function keeping() {
  const store = vi.fn<(projectId: string, paths: string[]) => Promise<void>>().mockResolvedValue();
  const said: string[] = [];
  const kept: string[] = [];
  const keeper = new Keeper({ store, report: ({ status }) => said.push(status), kept: (id) => kept.push(id) });
  return { keeper, store, said, kept };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("writes a refused file again, with those that changed since", async () => {
  const { keeper, store, said, kept } = keeping();
  store.mockRejectedValueOnce(Error("refused"));
  keeper.note([settings]);
  await keeper.flush();
  expect(said).toEqual(["failed"]);
  expect(keeper.state.refused).toEqual(["one"]);

  keeper.note([exclusions]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(store).toHaveBeenLastCalledWith("one", [settings, exclusions]);
  expect(said).toEqual(["failed", "kept"]);
  expect(kept).toEqual(["one"]);
});

it("keeps trying, ever more slowly, while the storage refuses", async () => {
  const { keeper, store, said } = keeping();
  store.mockRejectedValue(new StorageUnavailable("none"));
  keeper.note([settings]);
  await keeper.flush();
  await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000);
  expect(store).toHaveBeenCalledTimes(4);
  expect(said).toEqual(["unavailable"]);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(store.mock.calls.length).toBeGreaterThan(100);
  expect(keeper.holds("one")).toBe(true);
});

it("writes a file again when it changes during its own write", async () => {
  const { keeper, store, kept } = keeping();
  let finish = () => {};
  store.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
  keeper.note([settings]);
  const first = keeper.flush();
  await vi.advanceTimersByTimeAsync(0);
  keeper.note([settings]);
  const second = keeper.flush();
  finish();
  await first;
  expect(kept).toEqual([]);
  await second;
  expect(store).toHaveBeenCalledTimes(2);
  expect(kept).toEqual(["one"]);
});

it("forgets a project that was removed", async () => {
  const { keeper, store, said } = keeping();
  store.mockRejectedValue(Error("refused"));
  keeper.note([settings, "/projects/two/.corpuswright/project.json"]);
  await keeper.flush();
  keeper.forget("one");
  expect(keeper.state.refused).toEqual(["two"]);
  expect([...keeper.held()]).toEqual(["two"]);
  keeper.forget("two");
  expect(said).toEqual(["failed", "failed", "kept"]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(store).toHaveBeenCalledTimes(2);
});

it("keeps one project while another is too large for the storage", async () => {
  const { keeper, store, kept } = keeping();
  store.mockImplementation(async (projectId) => {
    if (projectId === "large") throw new DOMException("no room", "QuotaExceededError");
  });
  keeper.note(["/projects/large/.corpuswright/project.json", settings]);
  await keeper.flush();
  expect(kept).toEqual(["one"]);
  expect(keeper.state).toEqual({ status: "full", refused: ["large"], erased: [] });
});

it("writes nothing more of a project that was erased, and keeps it in memory", async () => {
  const { keeper, store, said, kept } = keeping();
  store.mockRejectedValueOnce(new ProjectErased());
  keeper.note([settings]);
  await keeper.flush();
  expect(keeper.state).toEqual({ status: "kept", refused: [], erased: ["one"] });
  keeper.note([exclusions]);
  await keeper.flush();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(store).toHaveBeenCalledTimes(1);
  expect(keeper.holds("one")).toBe(true);
  expect(kept).toEqual([]);
  keeper.forget("one");
  expect(keeper.holds("one")).toBe(false);
  expect(said).toHaveLength(2);
});
