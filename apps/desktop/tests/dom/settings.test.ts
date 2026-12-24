import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

vi.mock("../../src/app/system-ipc", () => ({
  invoke: vi.fn(), getVersion: vi.fn(async () => "1.2.3"), openUrl: vi.fn(),
}));

it("applies settings immediately, remembers the tab and restores defaults", async () => {
  document.body.innerHTML = new DOMParser().parseFromString(readFileSync("index.html", "utf8").replace(/<head>[\s\S]*?<\/head>/i, "").replace(/<script[\s\S]*?<\/script>/gi, ""), "text/html").body.innerHTML;
  localStorage.clear();
  const media = new EventTarget() as EventTarget & { matches: boolean };
  media.matches = true;
  vi.stubGlobal("matchMedia", () => media);
  const { initAppearance, currentAppearance, APPEARANCE_STORAGE_KEY, DEFAULT_APPEARANCE } = await import("../../src/app/appearance");
  const { initSettings } = await import("../../src/features/settings/controller");
  initAppearance();
  initSettings();
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
  const root = document.documentElement;
  button("#settings-button").click();
  expect(button("#settings-button").getAttribute("aria-expanded")).toBe("true");
  expect(button("#settings-appearance")).toBe(document.activeElement);
  expect(button("[data-reset]").disabled).toBe(true);
  button('[data-setting="theme"][data-value="dark"]').click();
  button('[data-setting="contrast"][data-value="high"]').click();
  expect(root.dataset.theme).toBe("high-contrast-dark");
  const slider = document.querySelector<HTMLInputElement>("#settings-size")!;
  slider.value = "20";
  slider.dispatchEvent(new Event("input", { bubbles: true }));
  expect(root.style.getPropertyValue("--cw-font-size-base")).toBe("20px");
  const face = document.querySelector<HTMLInputElement>('[name=settings-face][value=system-ui]')!;
  face.click();
  expect(currentAppearance()).toEqual({ theme: "dark", contrast: "high", size: 20, face: "system-ui" });
  expect(root.style.getPropertyValue("--cw-font-corpus")).toContain("Charis SIL");
  expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toEqual(currentAppearance());
  button("#settings-appearance").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(button("#settings-keyboard").getAttribute("aria-selected")).toBe("true");
  button("#settings-keyboard").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(button("#settings-about").getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector(".settings-cite")?.textContent).toContain("CorpusWright (Version");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(button("#settings-button").getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(button("#settings-button"));
  button("#settings-button").click();
  expect(button("#settings-about").getAttribute("aria-selected")).toBe("true");
  button("#settings-appearance").click();
  button("[data-reset]").click();
  expect(currentAppearance()).toEqual(DEFAULT_APPEARANCE);
  expect(button("[data-reset]").disabled).toBe(true);
  expect(root.dataset.theme).toBe("wright-light");
  media.matches = false;
  media.dispatchEvent(new Event("change"));
  expect(root.dataset.theme).toBe("wright-dark");
  button('[data-setting="theme"][data-value="light"]').click();
  media.dispatchEvent(new Event("change"));
  expect(root.dataset.theme).toBe("wright-light");
  vi.unstubAllGlobals();
});
