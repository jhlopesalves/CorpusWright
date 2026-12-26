import { expect } from "@wdio/globals";

describe("runtime-generated synthetic corpus workflow", () => {

  it("keeps the views visible and opens the project menu from the keyboard", async () => {
    await browser.setWindowSize(1200, 800);
    await expect($("#view-navigation")).toBeDisplayed();
    for (const view of ["prepare", "corpus", "words", "search", "ngrams", "keyness"]) {
      const button = await $(`[data-view="${view}"]`);
      await expect(button).toBeDisplayed();
      await expect(button).toBeDisabled();
      await expect(button).toHaveAttribute("aria-disabled", "true");
    }
    for (const button of await $$(".frame-view-planned")) {
      await expect(button).toBeDisplayed();
      await expect(button).toBeDisabled();
    }

    const trigger = await $("#app-menu-button");
    await browser.execute((element: HTMLElement) => element.focus(), trigger);
    await browser.keys("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await browser.keys("Tab");
    await expect($("#menu-new-project")).toBeFocused();
    await browser.keys("Escape");
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");

    await browser.keys("Space");
    await expect($("#app-menu")).toBeDisplayed();
    await browser.keys("Escape");
    await expect($("#app-menu")).not.toBeDisplayed();

    await $("#settings-button").click();
    await expect($("#settings")).toBeDisplayed();
    await expect($("#settings-appearance")).toBeFocused();
    await expect($("#settings-size")).toBeDisplayed();
    await browser.keys("Escape");
    await expect($("#settings")).not.toBeDisplayed();
    await expect($("#settings-button")).toBeFocused();
  });

  it("completes project, preparation, analysis, recovery, export, and reopen", async () => {
    const commands = [
      "create_corpus_project_command",
      "load_files_command",
      "preview_files_command",
      "preview_processed_files_command",
      "build_analysis_corpus_command",
      "query_frequency_list_command",
      "query_concordance_collocations_command",
      "cancel_concordance_command",
      "export_corpus_command",
      "open_corpus_project_command",
    ];
    const mocks = new Map<string, Awaited<ReturnType<typeof browser.tauri.mock>>>();
    for (const command of commands) {
      const mock = await browser.tauri.mock(command);
      await mock.mockResolvedValue({ ok: true });
      mocks.set(command, mock);
    }
    const concordance = await browser.tauri.mock("search_concordance_command");
    await concordance.mockResolvedValueOnce({ rows: [], distribution: { items: [] } });
    await concordance.mockRejectedValueOnce("synthetic backend failure");
    await concordance.mockResolvedValue({ rows: [], distribution: { items: [] } });

    const run = await $("#browser-workflow-run");
    await run.waitForClickable();
    await run.click();
    const reopened = await $("[data-step='project-reopened']");
    await reopened.waitForExist({ timeout: 20_000 });

    const expected = [
      "project-created", "corpus-imported", "source-previewed", "processed-previewed",
      "cleaning-changed", "analysis-built", "frequency-queried", "concordance-queried",
      "collocates-queried", "operation-cancelled", "backend-error-recovered",
      "corpus-exported", "project-reopened",
    ];
    const actual = await $$("#browser-workflow-log [data-step]").map((item) =>
      item.getAttribute("data-step")
    );
    expect(actual).toEqual(expected);

    const imported = mocks.get("load_files_command")!;
    await imported.update();
    expect(imported).toHaveBeenCalledTimes(1);
    expect(imported.mock.calls[0]![0].paths).toHaveLength(3);
    expect(imported.mock.calls[0]![0].paths[0]).toContain("generated-1.txt");
  });
});
