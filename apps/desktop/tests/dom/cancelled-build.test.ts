/** A build that is cancelled leaves the analysis before it, on the desktop and in a browser. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CorpusOverview } from "../../src/generated/CorpusOverview";

const core = vi.hoisted(() => ({ buildAnalysisCorpus: vi.fn(), computeCorpusOverview: vi.fn(), cancelAnalysisBuild: vi.fn(async () => undefined) }));
vi.mock("../../src/features/analyse/ipc", async (original) => ({ ...await original<object>(), ...core }));
vi.mock("../../src/features/analyse/workbench/shell", () => ({
  inputTextSourceLabel: () => "processed text", pluralise: vi.fn(), renderAnalyseWorkbench: vi.fn(), renderAnnotatedViews: vi.fn(),
}));
vi.mock("../../src/features/analyse/workbench/scope", () => ({ resetTextChoice: vi.fn() }));

const former = { totalTokens: 12 } as CorpusOverview;

async function building() {
  document.body.innerHTML = '<p id="status-bar"></p>';
  vi.resetModules();
  const build = await import("../../src/features/analyse/workbench/build");
  const { state } = await import("../../src/app/state");
  Object.assign(state, { projectCorpusFileCount: 2, analysisCorpus: former, activeProject: { rootPath: "/projects/one" } });
  let end = (_: Error) => {};
  core.buildAnalysisCorpus.mockReset().mockImplementation(() => new Promise((_, failed) => { end = failed; }));
  core.cancelAnalysisBuild.mockClear();
  const run = build.handleBuildAnalysisCorpus();
  await vi.waitFor(() => expect(core.buildAnalysisCorpus).toHaveBeenCalled());
  return { build, state, run, end: (message: string) => end(new Error(message)) };
}

describe.each(["desktop", "browser-app"])("in the application of the %s", (surface) => {
  beforeEach(() => { document.documentElement.dataset.surface = surface; });
  afterEach(() => { delete document.documentElement.dataset.surface; });

  it("keeps the former analysis, and offers the next build at once", async () => {
    const { build, state, run, end } = await building();
    expect(build.analysisBuildState().building).toBe(true);
    expect(state.analysisCorpus).toBe(former);
    const number = build.currentAnalysisRun();
    await build.handleBuildAnalysisCorpus();
    expect(core.cancelAnalysisBuild).toHaveBeenCalledOnce();
    end("Analysis build cancelled.");
    await run;
    expect(state.analysisCorpus).toBe(former);
    expect(build.currentAnalysisRun()).toBe(number);
    expect(build.currentAnalysisNotice()).toBeNull();
    expect(build.analysisBuildState().building).toBe(false);
    expect(document.querySelector("#status-bar")!.textContent).toBe("Analysis corpus build cancelled.");
  });

  it("shows no former analysis after a build that failed", async () => {
    const { build, state, run, end } = await building();
    end("There is no memory left.");
    await run;
    expect(state.analysisCorpus).toBeNull();
    expect(build.currentAnalysisNotice()?.message).toContain("There is no memory left.");
  });
});
