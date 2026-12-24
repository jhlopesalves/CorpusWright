import { describe, expect, it } from "vitest";

import { bindModalVisibility } from "../../src/app/modal";
import { projectCreationMetadataIsValid } from "../../src/features/project/creation-dialog";

describe("project creation metadata form", () => {
  it("requires the actual form values and a selected folder", () => {
    document.body.innerHTML = `<form><input id="name" required><select id="language" required>
      <option value="">Select</option><option value="en">English</option></select></form>`;
    const name = document.querySelector<HTMLInputElement>("#name")!;
    const language = document.querySelector<HTMLSelectElement>("#language")!;
    const valid = (folder: string) => projectCreationMetadataIsValid({ name: name.value, language: language.value, folder });
    expect(valid("/project")).toBe(false);
    name.value = "Synthetic study";
    expect(valid("/project")).toBe(false);
    language.value = "en";
    expect(valid("")).toBe(false);
    expect(valid("/project")).toBe(true);
  });
});

describe("settings modal visibility", () => {
  it("opens and closes from both real close controls", () => {
    document.body.innerHTML = `
      <button id="open">Settings</button><section id="modal" class="hidden">
      <button id="cancel">Cancel</button><button id="top">Close</button></section>
    `;
    const modal = document.querySelector<HTMLElement>("#modal")!;
    bindModalVisibility(
      {
        modal,
        open: document.querySelector("#open")!,
        close: [document.querySelector("#cancel")!, document.querySelector("#top")!],
      },
      () => modal.classList.remove("hidden"),
      () => modal.classList.add("hidden"),
    );
    document.querySelector<HTMLButtonElement>("#open")!.click();
    expect(modal.classList.contains("hidden")).toBe(false);
    document.querySelector<HTMLButtonElement>("#top")!.click();
    expect(modal.classList.contains("hidden")).toBe(true);
  });
});
