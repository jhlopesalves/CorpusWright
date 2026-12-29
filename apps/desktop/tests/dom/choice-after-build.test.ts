/** The button of the choice of texts comes with a new analysis, before its subcorpora are known. */
import { beforeEach, expect, it, vi } from "vitest";
import type { DocumentGroup } from "../../src/features/analyse/ipc";
import { knownAnswers } from "../known-corpus";

const core = vi.hoisted(() => ({ queryDocumentGroups: vi.fn() }));
vi.mock("../../src/features/analyse/ipc", async (original) => ({ ...await original<object>(), ...core }));
vi.mock("../../src/features/analyse/workbench/build", () => ({ askAnalysis: (question: () => unknown) => question() }));

const { groups, overview } = knownAnswers;

beforeEach(() => {
  document.body.innerHTML = '<div id="scope-anchor" hidden><button id="scope-button"><span></span></button><div id="scope-menu" hidden></div></div>';
  vi.resetModules();
});

it("shows the button at once, and hides it when there is no analysis", async () => {
  const { initTextChoice, resetTextChoice, textChoice } = await import("../../src/features/analyse/workbench/scope");
  const { state } = await import("../../src/app/state");
  let answer = (_: DocumentGroup[]) => {};
  core.queryDocumentGroups.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  initTextChoice(() => undefined);
  const anchor = document.querySelector<HTMLElement>("#scope-anchor")!;
  Object.assign(state, { analysisCorpus: overview, analysisConfig: {} });
  const known = resetTextChoice();
  expect(anchor.hidden).toBe(false);
  expect(textChoice.subcorpora).toEqual([]);
  answer(groups as unknown as DocumentGroup[]);
  await known;
  expect(anchor.hidden).toBe(false);
  expect(textChoice.subcorpora).toHaveLength(groups.length);
  state.analysisCorpus = null;
  await resetTextChoice();
  expect(anchor.hidden).toBe(true);
});
