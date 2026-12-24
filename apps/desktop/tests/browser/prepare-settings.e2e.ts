import { expect } from "@wdio/globals";
import { createDefaultCleaningConfig } from "../../src/features/prepare/cleaning/config.js";
import type { CleaningConfig } from "../../src/generated/CleaningConfig.js";
import { openProject, project, startApplication } from "./application.js";

async function openSettings(): Promise<void> {
  await $("#prep-tab-cleaning").click();
  await expect($("#prep-tab-cleaning")).toHaveAttribute("aria-selected", "true");
}

async function closeProject(): Promise<void> {
  await $("#app-menu-button").click();
  await $("#menu-close-project").click();
  await expect($("#app-menu-project")).toHaveText("No project");
}

async function reopenProject(): Promise<void> {
  await $(".recent-project-open").click();
  await expect($("#app-menu-project")).toHaveText(project.name);
  await expect($('[data-field="filter"]')).toBeDisplayed();
}

describe("project preparation settings", () => {
  beforeEach(async () => {
    await browser.setWindowSize(1200, 800);
    await startApplication();
    await openProject();
    await expect($("#app-menu-project")).toHaveText(project.name);
  });

  it("persists a change and opens a different project with its own settings", async () => {
    const save = await browser.tauri.mock("save_prepare_settings_command");
    await save.mockResolvedValue(null);
    await openSettings();
    await expect($('[data-field="rule:lowercase"]')).not.toBeChecked();
    await $('[data-field="rule:lowercase"]').click();

    await browser.waitUntil(async () => { await save.update(); return save.mock.calls.length > 0; });
    expect(save).toHaveBeenCalledTimes(1);
    const saved = save.mock.calls[0]![0].cleaningConfig as CleaningConfig;
    expect(saved.lowercase).toBe(true);
    expect(save.mock.calls[0]![0].rootPath).toBe(project.rootPath);
    expect(saved.prepare_exclusions_digest).toBeUndefined();

    await closeProject();
    const read = await browser.tauri.mock("read_prepare_settings_command");
    await read.mockResolvedValue(saved);
    await reopenProject();
    await openSettings();
    await expect($('[data-field="rule:lowercase"]')).toBeChecked();

    await closeProject();

    const other = { ...project, name: "Another project", rootPath: "/tmp/corpuswright-browser/other" };
    const open = await browser.tauri.mock("open_corpus_project_command");
    await open.mockResolvedValue(other);
    await read.mockResolvedValue(null);
    await $(".recent-project-open").click();
    await expect($("#app-menu-project")).toHaveText(other.name);
    await openSettings();
    await expect($('[data-field="rule:lowercase"]')).not.toBeChecked();
  });

  it("loads and saves configuration files using the existing format", async () => {
    const config: CleaningConfig = {
      ...createDefaultCleaningConfig(),
      lowercase: true,
      remove_pdf_page_labels: true,
      remove_patterns: ["Notice"],
    };
    const dialog = await browser.tauri.mock("plugin:dialog|open");
    await dialog.mockResolvedValue("/tmp/cleaning.json");
    const read = await browser.tauri.mock("read_config_file_command");
    await read.mockResolvedValue(JSON.stringify({ cleaning_config: config }));
    const saveDialog = await browser.tauri.mock("plugin:dialog|save");
    await saveDialog.mockResolvedValue("/tmp/cleaning-saved.json");
    const saveFile = await browser.tauri.mock("save_config_file_command");
    await saveFile.mockResolvedValue(null);
    const saveProject = await browser.tauri.mock("save_prepare_settings_command");
    await saveProject.mockResolvedValue(null);

    await openSettings();
    await $('[data-action="load"]').click();
    await expect($('[data-field="rule:lowercase"]')).toBeChecked();
    await $('[data-action="save"]').click();
    await browser.waitUntil(async () => { await saveFile.update(); return saveFile.mock.calls.length > 0; });
    expect(JSON.parse(saveFile.mock.calls[0]![0].content)).toEqual(config);

    await browser.waitUntil(async () => { await saveProject.update(); return saveProject.mock.calls.length > 0; });
    expect(saveProject.mock.calls[0]![0].cleaningConfig).toEqual(config);
  });

  it("restores a legacy decision exactly once when its rule was saved too", async () => {
    await closeProject();
    const entry = {
      decision: "accepted",
      candidate_signature: "notice",
      candidate_text: "Notice",
      scope: "whole_line",
      matcher_kind: "literal",
      rule_id: "repeated-artifact:whole_line:notice",
      updated_at: "2026-12-23T00:00:00Z",
    };
    const legacy = await browser.tauri.mock("load_repeated_artifact_decisions_command");
    await legacy.mockResolvedValue(JSON.stringify({ version: 1, decisions: { notice: entry } }));
    const read = await browser.tauri.mock("read_prepare_settings_command");
    await read.mockResolvedValue(null);
    await reopenProject();
    await openSettings();
    await expect($$('[data-action^="forget:"]')).toBeElementsArrayOfSize(1);
    const save = await browser.tauri.mock("save_prepare_settings_command");
    await save.mockResolvedValue(null);
    await $('[data-field="rule:lowercase"]').click();

    await browser.waitUntil(async () => { await save.update(); return save.mock.calls.length > 0; });
    const saved = save.mock.calls[0]![0].cleaningConfig as CleaningConfig;
    expect(saved.removal_rules).toHaveLength(1);
    await closeProject();
    await read.mockResolvedValue(saved);
    await reopenProject();
    await openSettings();
    await expect($$('[data-action^="forget:"]')).toBeElementsArrayOfSize(1);
    await expect($('[data-field="rule:lowercase"]')).toBeChecked();
  });

  it("stops opening a project if its preparation settings are damaged", async () => {
    await closeProject();
    const read = await browser.tauri.mock("read_prepare_settings_command");
    await read.mockRejectedValue("Preparation settings are damaged.");
    await $(".recent-project-open").click();
    await expect($("#welcome-status")).toHaveText("Preparation settings are damaged.");
    await expect($("#app-menu-project")).toHaveText("No project");
  });
});
