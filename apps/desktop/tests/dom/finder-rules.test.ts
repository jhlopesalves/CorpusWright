import { beforeEach, expect, it, vi } from "vitest";
import { state, type ActiveProject } from "../../src/app/state";
import { invoke as file, open } from "../../src/app/system-ipc";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config";
import { loadDecisionsForProject, syncDecisionsWithActiveRules } from "../../src/features/prepare/cleaning/finder-decisions";
import { invoke } from "../../src/features/prepare/ipc";
import { Inspection } from "../../src/features/prepare/screen/inspection";
import { cleaning, loadSettings } from "../../src/features/prepare/screen/rules";
import type { RemovalRule } from "../../src/generated/RemovalRule";

vi.mock("../../src/features/prepare/ipc", () => ({ invoke: vi.fn() }));
vi.mock("../../src/app/system-ipc", () => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn() }));

const accepted = {
  decision: "accepted", candidate_signature: "exact_1", candidate_text: "Notice", scope: "whole_line",
  matcher_kind: "literal", rule_id: "repeated-artifact:whole_line:exact_1", updated_at: "2026-06-01T00:00:00Z",
};
const family = { ...accepted, candidate_signature: "norm_2", candidate_text: "page #", scope: "page_bottom",
  matcher_kind: "normalized_line", rule_id: "repeated-artifact:normalized-line:page_bottom:norm_2" };
const listed = () => {
  const box = document.createElement("div");
  box.innerHTML = cleaning(state.activeCleaningConfig, [], 2, new Map(), new Map(), [], "", false);
  return [...box.querySelectorAll('[data-action^="forget:"]')]
    .map(button => [button.previousElementSibling!.textContent, button.textContent]);
};

beforeEach(() => {
  state.activeProject = { name: "Old project", rootPath: "/old" } as ActiveProject;
  state.activeCleaningConfig = createDefaultCleaningConfig();
});

it("opens a project with the finder's decisions, lists its rules and forgets a removed one", async () => {
  const mock = vi.mocked(invoke);
  mock.mockImplementation(async command => command === "load_repeated_artifact_decisions_command"
    ? JSON.stringify({ version: 1, decisions: { exact_1: accepted, norm_2: family,
      exact_3: { ...accepted, decision: "dismissed", candidate_text: "Kept", rule_id: "" } } })
    : undefined);
  await loadDecisionsForProject("/old");
  expect(state.activeCleaningConfig.removal_rules).toMatchObject([
    { id: accepted.rule_id, scope: "whole_line", enabled: true, matcher: { kind: "literal", text: "Notice" } },
    { id: family.rule_id, scope: "page_bottom", enabled: true, matcher: { kind: "normalized_line", normalized_key: "page #" } },
  ]);
  expect(listed()).toEqual([["Whole line: Notice", "Remove"], ["Page bottom family: page #", "Remove"]]);
  // The settings may already hold the rule: the decision does not add it again.
  await loadDecisionsForProject("/old");
  expect(state.activeCleaningConfig.removal_rules).toHaveLength(2);

  state.activeCleaningConfig.removal_rules.shift();
  await syncDecisionsWithActiveRules();
  const saved = mock.mock.calls.find(([command]) => command === "save_repeated_artifact_decisions_command")![1] as { content: string };
  expect(Object.keys(JSON.parse(saved.content).decisions)).toEqual(["norm_2", "exact_3"]);
});

it("loads the finder's rules from a settings file, in either form of the file", async () => {
  const rule: RemovalRule = { id: accepted.rule_id, label: "Whole line: Notice", source: "promoted_repeated_artifact",
    matcher: { kind: "literal", text: "Notice" }, scope: "whole_line", enabled: true };
  const config = { ...createDefaultCleaningConfig(), removal_rules: [rule] };
  vi.mocked(open).mockResolvedValue("/settings.json");
  for (const content of [config, { cleaning_config: config }]) {
    vi.mocked(file).mockResolvedValue(JSON.stringify(content));
    state.activeCleaningConfig = (await loadSettings())!;
    expect(state.activeCleaningConfig.removal_rules).toEqual([rule]);
    expect(listed()).toEqual([["Whole line: Notice", "Remove"]]);
  }
});

it("scans with the settings that identify the excluded passages of the project", async () => {
  const mock = vi.mocked(invoke).mockResolvedValue(undefined);
  state.activeProject!.prepareExclusionsDigest = "saved";
  await new Inspection(state.activeProject!, []).scan(3);
  expect(mock).toHaveBeenLastCalledWith("scan_repeated_passages_command", expect.objectContaining({
    cleaningConfig: expect.objectContaining({ prepare_exclusions_digest: "saved" }),
  }));
});

it("does not treat a damaged or inaccessible decision file as an empty one", async () => {
  const mock=vi.mocked(invoke);
  mock.mockReset().mockRejectedValueOnce(new Error("Could not read decisions"));
  await expect(loadDecisionsForProject("/old")).rejects.toThrow("Could not read decisions");
  mock.mockResolvedValueOnce('{"version":1,"decisions":{"broken":null}}');
  await expect(loadDecisionsForProject("/old")).rejects.toThrow();
  expect(mock.mock.calls.some(([command])=>command==="save_repeated_artifact_decisions_command")).toBe(false);
});

it("exposes a failed save and retains the removal for retry",async()=>{
  const mock=vi.mocked(invoke);
  const prior=JSON.stringify({version:1,decisions:{exact_1:accepted}});
  mock.mockReset().mockResolvedValueOnce(prior).mockRejectedValueOnce(new Error("Could not replace decisions")).mockResolvedValueOnce(undefined);
  await loadDecisionsForProject("/old");state.activeCleaningConfig.removal_rules=[];
  await expect(syncDecisionsWithActiveRules()).rejects.toThrow("Could not replace decisions");
  await syncDecisionsWithActiveRules();
  const calls=mock.mock.calls.filter(([command])=>command==="save_repeated_artifact_decisions_command");
  expect(calls).toHaveLength(2);
  expect(calls[1]![1]).toMatchObject({expectedContent:prior});
});

it("serialises updates with the preceding acknowledged file as their expected content",async()=>{
  const mock=vi.mocked(invoke);
  const prior=JSON.stringify({version:1,decisions:{exact_1:accepted,norm_2:family}});
  let resolve:()=>void=()=>{};
  mock.mockReset().mockResolvedValueOnce(prior).mockImplementationOnce(()=>new Promise<void>(done=>{resolve=done;})).mockResolvedValueOnce(undefined);
  await loadDecisionsForProject("/old");
  state.activeCleaningConfig.removal_rules.shift();
  const first=syncDecisionsWithActiveRules();
  await new Promise(done=>setTimeout(done,0));
  state.activeCleaningConfig.removal_rules=[];
  const second=syncDecisionsWithActiveRules();
  await new Promise(done=>setTimeout(done,0));
  const saves=()=>mock.mock.calls.filter(([command])=>command==="save_repeated_artifact_decisions_command");
  try{expect(saves()).toHaveLength(1);}finally{resolve();await Promise.allSettled([first,second]);}
  expect(saves()).toHaveLength(2);
  expect(saves()[1]![1]).toMatchObject({expectedContent:(saves()[0]![1] as {content:string}).content});
});
