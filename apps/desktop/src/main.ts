/**
 * Application composition root.
 *
 * Initialisation order establishes shared state and DOM references before feature controllers
 * register their callbacks. Feature modules own subsequent interaction lifecycles.
 */
import "./app/state";
import { initPreparation } from "./features/prepare/screen/controller";
import "./app/dom";

import { initAboutModal } from "./app/about-modal";
import { initAppearanceDialog } from "./app/appearance";
import { initCorpusHandlers } from "./features/prepare/corpus/controller";
import { initExport } from "./features/prepare/export";
import { initProjectEntry } from "./features/project/controller";
import { initAppChrome, initThemeToggle } from "./app/theme";
import { initWorkbenches } from "./features/analyse/workbench";

function init(): void {
  initCorpusHandlers();

  initProjectEntry();
  initPreparation();

  initExport();

  initAppearanceDialog();

  initThemeToggle();

  initWorkbenches();

  initAboutModal();

  initAppChrome();

}

document.addEventListener("DOMContentLoaded", init);

if (import.meta.env.VITE_BROWSER_WORKFLOW === "1"
  && new URLSearchParams(window.location.search).has("browser-workflow")) {
  void import("./testing/browser-workflow").then(({ installBrowserWorkflowHarness }) => {
    installBrowserWorkflowHarness();
  });
}
