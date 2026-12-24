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
import {
  configureFileListCallbacks,
  initFileFilter,
  initSelectionControls,
  initVirtualScroll,
} from "./features/prepare/corpus/file-list";
import {
  initPreviewTabs,
  invalidatePreviewSession,
  schedulePreviewUpdate,
  updatePreview,
} from "./features/prepare/preview/controller";
import { initProjectEntry } from "./features/project/controller";
import { handlePreviewTabChanged, initSearch } from "./features/prepare/search";
import { syncInitialSettingsControls } from "./app/settings-modal";
import { initAppChrome, initThemeToggle } from "./app/theme";
import { initWorkbenches } from "./features/analyse/workbench";
import { updateWordCount } from "./features/prepare/corpus/word-count";

function init(): void {
  syncInitialSettingsControls();

  initCorpusHandlers({
    updateWordCount,
  });

  initProjectEntry();
  initPreparation();

  initExport();

  configureFileListCallbacks({
    updatePreview,
    schedulePreviewUpdate,
    invalidatePreviewSession,
  });
  initVirtualScroll();

  initAppearanceDialog();

  initThemeToggle();

  initWorkbenches();

  initAboutModal();

  initSearch({
    schedulePreviewUpdate,
  });

  initFileFilter();

  initPreviewTabs({
    onPreviewTabChanged: handlePreviewTabChanged,
  });

  initSelectionControls();

  initAppChrome();

}

document.addEventListener("DOMContentLoaded", init);

if (import.meta.env.VITE_BROWSER_WORKFLOW === "1"
  && new URLSearchParams(window.location.search).has("browser-workflow")) {
  void import("./testing/browser-workflow").then(({ installBrowserWorkflowHarness }) => {
    installBrowserWorkflowHarness();
  });
}
