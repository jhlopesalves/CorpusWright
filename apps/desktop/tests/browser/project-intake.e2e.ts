import { expect } from "@wdio/globals";
import { openProject, project, startApplication } from "./application.js";

const form = "#project-create-form";
const confirm = "#confirm-project-create-btn";
const folder = "/tmp/corpuswright-browser/intake";
const file = "/tmp/corpuswright-browser/a.txt";
const summary = "#project-create-source-summary";

async function choose(selector: string, result: string | string[] | null) {
  const picker = await browser.tauri.mock("plugin:dialog|open");
  await picker.mockResolvedValue(result);
  await $(selector).click();
}

async function mockInspection(files: string[], folders: string[], skipped = 0) {
  const inspect = await browser.tauri.mock("inspect_project_intake_command");
  await inspect.mockResolvedValue({ files, folders, skipped });
  return inspect;
}

describe("Project intake", () => {
  beforeEach(async () => {
    await browser.setWindowSize(1200, 800);
    await startApplication();
  });

  it("does not create anything during selection; files require a project folder", async () => {
    const create = await browser.tauri.mock("create_corpus_project_command");
    await create.mockRejectedValue("This folder already contains a CorpusWright project.");
    await expect($(form)).not.toBeDisplayed();
    await choose("#project-create-add-files", null);
    await expect($(form)).not.toBeDisplayed();
    const inspect = await mockInspection([file], []);
    await choose("#project-create-add-files", [file]);
    await expect($(summary)).toHaveText("1 file.");
    await expect($(form)).toBeDisplayed();
    await $("#project-create-name").setValue("New texts");
    await $("#project-create-language").selectByAttribute("value", "en");
    await expect($(confirm)).toBeDisabled();
    await choose("#project-create-change-root", null);
    await expect($(confirm)).toBeDisabled();
    await choose("#project-create-change-root", folder);
    await expect($(confirm)).toBeEnabled();
    await create.update();
    expect(create.mock.calls.length).toBe(0);
    await $(confirm).click();
    await expect($("#welcome-status")).toHaveText("This folder already contains a CorpusWright project.");
    await expect($(form)).toBeDisplayed();
    await create.update();
    expect(create.mock.calls[0]![0].request).toEqual({
      rootPath: folder, name: "New texts", language: "en", description: null,
    });
    await inspect.update();
    expect(inspect.mock.calls[0]![0].paths).toEqual([file]);
    await $("#cancel-project-create-btn").click();
    await expect($(form)).not.toBeDisplayed();
  });

  it("combines folders, files and dropped paths without an early write", async () => {
    const create = await browser.tauri.mock("create_corpus_project_command");
    await create.mockRejectedValue("Unexpected creation");
    const first = [folder + "/one/a.txt", folder + "/two/b.docx"];
    await mockInspection(first, [folder], 1);
    await choose("#project-create-add-folder", folder);
    await expect($(summary)).toHaveText("2 files in 2 subcorpora: one (1), two (1). 1 file in unsupported formats skipped.");
    await expect($("#project-create-root")).toHaveText(folder);
    await expect($("#project-create-name")).toHaveValue("intake");
    await $("#project-create-name").setValue("My chosen name");
    const inspect = await mockInspection([...first, file], [folder], 1);
    await choose("#project-create-add-files", [file]);
    await expect($(summary)).toHaveText(expect.stringContaining("3 files"));
    await inspect.update();
    expect(inspect.mock.calls.at(-1)![0].paths).toEqual([folder, file]);
    const dropped = "/tmp/corpuswright-browser/drop";
    const combined = await mockInspection([...first, file, dropped + "/new.pdf"], [folder, dropped]);
    await browser.tauri.emitEvent("tauri://drag-drop", { paths: [dropped], position: { x: 20, y: 20 } });
    await expect($(summary)).toHaveText(expect.stringContaining("4 files"));
    await expect($("#project-create-root")).toHaveText("No folder selected.");
    await expect($("#project-create-name")).toHaveValue("My chosen name");
    await combined.update();
    expect(combined.mock.calls.at(-1)![0].paths).toEqual([folder, file, dropped]);
    await create.update();
    expect(create.mock.calls.length).toBe(0);
    await $("#cancel-project-create-btn").click();
    await expect($(form)).not.toBeDisplayed();
  });

  it("fits the start form and recent projects at every required width and font size", async () => {
    for (const size of [12, 16, 20]) {
      await startApplication(size);
      await mockInspection([file], []);
      await choose("#project-create-add-files", [file]);
      await expect($(form)).toBeDisplayed();
      for (const width of [760, 1024, 1200, 1920]) {
        await browser.setWindowSize(width, 800);
        expect(await browser.execute(() => {
          const page = document.querySelector<HTMLElement>("#welcome-screen")!;
          const content = document.querySelector<HTMLElement>(".welcome-content")!;
          return page.scrollWidth <= page.clientWidth + 1 && content.scrollWidth <= content.clientWidth + 1;
        })).toBe(true);
      }
    }
  });

  it("keeps an active project on cancellation, and removes a recent entry from the list only", async () => {
    await openProject();
    await $("#app-menu-button").click();
    await $("#menu-new-project").click();
    await expect($("#welcome-screen")).toBeDisplayed();
    await expect($("#app-menu-project")).toHaveText(project.name);
    await $("#cancel-project-create-btn").click();
    await expect($("#preparation")).toBeDisplayed();
    await expect($("#preparation h1")).toHaveText(project.name);
    await $("#app-menu-button").click();
    await $("#menu-new-project").click();
    await $(".recent-project-remove").click();
    await expect($(".recent-projects-empty")).toHaveText("No recent projects yet.");
    await $("#cancel-project-create-btn").click();
    await expect($("#preparation h1")).toHaveText(project.name);
  });
});
