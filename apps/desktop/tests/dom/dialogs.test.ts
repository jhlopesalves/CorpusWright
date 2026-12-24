import { describe, expect, it } from "vitest";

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
