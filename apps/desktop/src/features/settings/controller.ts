import { DEFAULT_APPEARANCE, currentAppearance, fontOption, missingSymbols, setAppearance } from "../../app/appearance";
import { getVersion, invoke, openUrl } from "../../app/system-ipc";
import { state } from "../../app/state";
import type { PreparationBlock } from "../../generated/PreparationBlock";
import { effectiveCleaningConfig } from "../prepare/cleaning/effective-config";
import { hasText } from "../prepare/screen/inspection";
import { aboutPage, appearancePage, citation, isDefault, keyboardPage } from "./view";
import config from "../../../src-tauri/tauri.conf.json";

type Tab = "appearance" | "keyboard" | "about";

export function initSettings() {
  const panel = document.querySelector<HTMLElement>("#settings")!;
  const opener = document.querySelector<HTMLButtonElement>("#settings-button")!;
  const body = document.querySelector<HTMLElement>("#settings-body")!;
  const tabs = [...panel.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  let tab: Tab = "appearance";
  let version = config.version;
  let sample = "";
  let sampleGeneration = 0;
  const isNative = "__TAURI_INTERNALS__" in window;

  function sync() {
    if (panel.hidden || tab !== "appearance") return;
    const prefs = currentAppearance();
    for (const button of body.querySelectorAll<HTMLButtonElement>("[data-setting]")) {
      button.setAttribute("aria-pressed", String(prefs[button.dataset.setting as "theme" | "contrast"] === button.dataset.value));
    }
    const slider = body.querySelector<HTMLInputElement>("#settings-size")!;
    slider.value = String(prefs.size);
    slider.style.setProperty("--settings-slider-position", `${(prefs.size - 12) / 8 * 100}%`);
    body.querySelector("output")!.textContent = prefs.size === 16 ? "16, default" : String(prefs.size);
    const font = fontOption(prefs.face);
    body.querySelector<HTMLInputElement>(`[name=settings-face][value="${font.id}"]`)!.checked = true;
    body.querySelector("#settings-lacks")!.textContent = missingSymbols(font);
    const text = body.querySelector<HTMLElement>("#settings-sample-text")!;
    text.textContent = sample;
    text.hidden = !sample;
    text.lang = state.activeProject?.language ?? "und";
    body.querySelector<HTMLButtonElement>("[data-reset]")!.disabled = isDefault(prefs);
  }

  async function refreshSample() {
    const ticket = ++sampleGeneration;
    const project = state.activeProject;
    sample = "";
    sync();
    if (!project || panel.hidden || tab !== "appearance") return;
    const version = state.currentCorpusVersion;
    const source = state.projectSources.find(hasText);
    if (!source) return;
    try {
      const blocks = await invoke<PreparationBlock[]>("preparation_blocks_command", {
        corpusVersion: version, cleaningConfig: effectiveCleaningConfig(), sourcePath: source.path, ranges: [],
      });
      if (ticket !== sampleGeneration || state.activeProject !== project || state.currentCorpusVersion !== version) return;
      const text = blocks.flatMap(block => block.kind === "changed" ? block.was : block.lines).join(" ").replace(/\s+/g, " ").trim();
      // Use a complete sentence when the first text contains one.
      sample = text.match(/[^.!?]+[.!?](?=\s|$)/)?.[0].trim() ?? text.slice(0, 160);
      sync();
    } catch { /* An unavailable sample does not block appearance settings. */ }
  }

  function draw() {
    for (const button of tabs) {
      const active = button.dataset.tab === tab;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      if (active) body.setAttribute("aria-labelledby", button.id);
    }
    body.innerHTML = tab === "appearance" ? appearancePage() : tab === "keyboard" ? keyboardPage() : aboutPage(version);
    body.scrollTop = 0;
    sync();
    if (tab === "appearance") void refreshSample();
  }

  function openPanel() {
    panel.hidden = false;
    opener.setAttribute("aria-expanded", "true");
    document.body.classList.add("with-settings");
    draw();
    tabs.find(button => button.dataset.tab === tab)?.focus();
  }

  function closePanel() {
    if (panel.hidden) return;
    panel.hidden = true;
    sampleGeneration++;
    opener.setAttribute("aria-expanded", "false");
    document.body.classList.remove("with-settings");
    opener.focus();
  }

  opener.addEventListener("click", () => panel.hidden ? openPanel() : closePanel());
  panel.querySelector(".settings-close")!.addEventListener("click", closePanel);
  panel.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    if (button) {
      if (button.dataset.tab) { tab = button.dataset.tab as Tab; draw(); }
      if (button.dataset.setting === "theme") setAppearance({ theme: button.dataset.value as "system" | "light" | "dark" });
      if (button.dataset.setting === "contrast") setAppearance({ contrast: button.dataset.value as "standard" | "high" });
      if ("reset" in button.dataset) { setAppearance(DEFAULT_APPEARANCE); body.querySelector<HTMLElement>("[data-setting]")?.focus(); }
      if ("notices" in button.dataset) void import("./notices").then(({ showNotices }) => showNotices());
      if ("copy" in button.dataset) {
        void navigator.clipboard.writeText(citation(version)).then(() => { button.textContent = "Copied"; }, () => {
          const selection = document.getSelection();
          if (selection) selection.selectAllChildren(body.querySelector(".settings-cite")!);
        });
      }
    }
    const anchor = (event.target as Element).closest<HTMLAnchorElement>("a");
    if (anchor && isNative) { event.preventDefault(); void openUrl(anchor.href).catch(() => {}); }
  });
  panel.addEventListener("input", event => {
    const input = event.target as HTMLInputElement;
    if (input.id === "settings-size") setAppearance({ size: input.valueAsNumber });
  });
  panel.addEventListener("change", event => {
    const input = event.target as HTMLInputElement;
    if (input.name === "settings-face") setAppearance({ face: input.value });
  });
  panel.addEventListener("keydown", event => {
    const index = tabs.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ?
      (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    tab = tabs[next].dataset.tab as Tab;
    draw();
    tabs[next].focus();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden && !document.querySelector<HTMLDialogElement>("#settings-notices")!.open
      && !document.querySelector('.modal:not(.hidden):not([hidden])')) {
      event.preventDefault(); event.stopPropagation(); closePanel();
    }
  }, true);
  document.addEventListener("appearance-changed", sync);
  window.addEventListener("corpuswright:prepare-loaded", () => void refreshSample());
  if (isNative) void getVersion().then(value => {
    version = value;
    if (!panel.hidden && tab === "about") draw();
  }).catch(() => {});
}
