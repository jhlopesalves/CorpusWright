/**
 * The projects of the browser application: what is said of files that are not opened, and a removal.
 *
 * Usage: node website/app-projects.mjs STAGE_DIR [SCENARIO...]
 */
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import {
  createProject, end, errorsOf, launch, openPage, pick, runScenarios, serve, watchStorage, writeFiles,
} from "./app-harness.mjs";

const [stageArgument, ...chosen] = process.argv.slice(2);
if (!stageArgument) throw new Error("Usage: node website/app-projects.mjs STAGE_DIR [SCENARIO...]");

const { server, address } = await serve(resolve(stageArgument));
const browser = await launch();

/** A context with its own storage, whose pages must not report an error. */
async function visitor() {
  const context = await browser.newContext({ viewport: { width: 1366, height: 820 } });
  await watchStorage(context);
  return { context, errors: errorsOf(context), open: () => openPage(context, address) };
}

async function closeProject(page) {
  await page.locator("#app-menu-button").click();
  await page.locator("#menu-close-project").click();
  await page.locator("#welcome-screen").waitFor({ state: "visible" });
}

const scenarios = {
  async files(folder) {
    const { errors, open } = await visitor();
    const page = await open();
    const notOpened = page.locator("#browser-not-opened");
    const pdf = "%PDF-1.4";
    const give = (button, paths) => pick(page, page.locator(button), paths);

    await writeFiles(folder, { "only/one.pdf": pdf, "only/two.pdf": pdf, "only/deep/three.PDF": pdf });
    await give("#project-create-add-folder", join(folder, "only"));
    await notOpened.getByText("3 PDF files not opened. PDF files are supported in the desktop application.").waitFor();
    assert.deepEqual((await notOpened.locator("li").allTextContents()).sort(),
      ["only/deep/three.PDF", "only/one.pdf", "only/two.pdf"]);
    assert.equal(await page.locator("#project-create-form").isVisible(), false);
    await notOpened.getByRole("button", { name: "Close the list of files not opened" }).click();
    assert.equal(await notOpened.isVisible(), false);

    // More text than the limit is refused by its size, before it is read.
    await writeFiles(folder, { "large/a.txt": "word ".repeat(3_200_000), "large/b.txt": "word ".repeat(3_200_000) });
    await give("#project-create-add-folder", join(folder, "large"));
    await page.getByText("The selection exceeds the limit of 30 MB or 5,000 files: 2 files, 32 MB.").first().waitFor();
    assert.equal(await page.locator("#project-create-form").isVisible(), false);
    await writeFiles(folder, Object.fromEntries(Array.from({ length: 5_001 }, (_, n) => [`many/${n}.txt`, "word"])));
    await give("#project-create-add-folder", join(folder, "many"));
    await page.getByText("The selection exceeds the limit of 30 MB or 5,000 files: 5,001 files, 0 MB.").first().waitFor();

    // A mixture opens what it can and names the rest, there and in Prepare.
    await writeFiles(folder, {
      "mixed/a.txt": "Invented words in a first text.", "mixed/b.html": "<p>Invented words in a second text.</p>",
      "mixed/c.pdf": pdf, "mixed/picture.png": "not a picture",
    });
    await createProject(page, join(folder, "mixed"), "Mixed files");
    await notOpened.getByText("1 PDF file not opened.").waitFor();
    await notOpened.getByText("1 file not opened. Plain text, HTML and Word files are supported.").waitFor();
    assert.deepEqual(await notOpened.locator("li").allTextContents(), ["mixed/c.pdf", "mixed/picture.png"]);

    // The dialogue names the project. Cancel keeps it and the button removes it.
    await closeProject(page);
    const remove = page.getByRole("button", { name: "Remove from this browser" });
    await remove.click();
    const dialogue = page.locator("#remove-project-dialog");
    await dialogue.getByText("Mixed files").waitFor();
    assert.equal(await dialogue.getByRole("button", { name: "Cancel" }).evaluate((node) => node === document.activeElement), true);
    await dialogue.getByRole("button", { name: "Cancel" }).click();
    await page.reload();
    await page.locator(".recent-project-name", { hasText: "Mixed files" }).waitFor();
    await remove.click();
    await dialogue.getByRole("button", { name: "Remove project" }).click();
    await page.locator(".recent-projects-empty").waitFor();
    await page.reload();
    await page.locator(".recent-projects-empty").waitFor();
    assert.deepEqual(errors, []);
  },
};

await runScenarios(scenarios, chosen);
await end(browser, server);
