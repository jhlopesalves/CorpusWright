/** The export of an application that has no folders to write in. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { state, type ActiveProject } from "../../src/app/state";
import { invoke, open } from "../../src/features/prepare/ipc";

vi.mock("../../src/features/prepare/ipc", () => ({ invoke: vi.fn(), listen: vi.fn(async () => () => undefined), open: vi.fn() }));

async function exporting() {
  document.body.innerHTML = '<button id="menu-save-corpus"></button><p id="status-bar"></p>';
  vi.resetModules();
  const { exportProcessedCorpus } = await import("../../src/features/prepare/export");
  const { state: fresh } = await import("../../src/app/state");
  Object.assign(fresh, { projectCorpusFileCount: 2, activeProject: { name: "One: two / three", rootPath: "/projects/x" } as ActiveProject });
  return { run: exportProcessedCorpus, said: () => document.querySelector("#status-bar")!.textContent };
}

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  document.documentElement.dataset.surface = "browser-app";
  vi.useFakeTimers({ now: new Date(2026, 11, 28, 9, 5, 7), toFake: ["Date"] });
});
afterEach(() => {
  delete document.documentElement.dataset.surface;
  state.activeProject = null;
  vi.useRealTimers();
});

it("asks for no folder, and names one file after the project and the time", async () => {
  const { run, said } = await exporting();
  vi.mocked(invoke).mockResolvedValue({ files_exported: 2, warnings_count: 0 });
  await run();
  expect(open).not.toHaveBeenCalled();
  const [command, args] = vi.mocked(invoke).mock.lastCall!;
  expect(command).toBe("export_corpus_command");
  expect((args as { outputDir: string }).outputDir).toMatch(/^One.*three_corpuswright_processed_20261228_090507$/);
  expect(said()).toMatch(/^Cleaned-corpus export: 2 files written to One.*_20261228_090507\.zip$/);
});

it("offers no second export during the first, and offers one after it is cancelled", async () => {
  const { run, said } = await exporting();
  let cancel = (_: Error) => {};
  vi.mocked(invoke).mockReturnValue(new Promise((_, failed) => { cancel = failed; }));
  const running = run();
  const button = document.querySelector<HTMLButtonElement>("#menu-save-corpus")!;
  await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
  expect(button.disabled).toBe(true);
  cancel(new Error("Export cancelled."));
  await running;
  expect(said()).toBe("Export cancelled.");
  expect(button.disabled).toBe(false);
});
