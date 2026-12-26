import { expect, it, vi } from "vitest";
import { state, type ActiveProject } from "../../src/app/state";
import { Inspection } from "../../src/features/prepare/screen/inspection";
import { invoke } from "../../src/features/prepare/ipc";

vi.mock("../../src/features/prepare/ipc", () => ({ invoke: vi.fn() }));

it("serialises quick edits using the last saved digest and ignores late project answers", async () => {
  const project = { rootPath: "/corpus" } as ActiveProject;
  state.activeProject = project;
  const inspection = new Inspection(project, []);
  const paths = ["a", "b"];
  const items = [0, 3].map(start => ({ places: [{ text: 0, start, end: start }] }));
  const mock = vi.mocked(invoke);
  mock.mockImplementation(async (_, request) => ({
    digest: String(mock.mock.calls.length), applied: request!.exclusions, speakerLabels: [], textsNotApplied: 0,
  }));
  await Promise.all(items.map(item => inspection.change(paths, items, new Set([item]), true)));
  expect(mock.mock.calls[1][1]).toMatchObject({
    cleaningConfig: { prepare_exclusions_digest: "1" },
    exclusions: [{ sourcePath: "a", ranges: [{ start: 0, end: 0 }, { start: 3, end: 3 }] }],
  });
  const late = inspection.read();
  state.activeProject = null;
  await late;
  expect(project.prepareExclusionsDigest).toBe("2");
});
