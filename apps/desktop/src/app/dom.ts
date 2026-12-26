/**
 * Typed references for the static application shell.
 *
 * The entry point imports this module after the document is ready, so feature code can share one
 * stable set of elements and keep lookup details outside interaction lifecycles.
 */
function getElement<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export const dom = {
  welcomeScreen: getElement<HTMLElement>("welcome-screen"),
  projectWorkspace: getElement<HTMLElement>("project-workspace"),
  prepareWorkbench: getElement<HTMLElement>("prepare-workbench"),
  corpusView: getElement<HTMLElement>("corpus-view"),
  wordsView: getElement<HTMLElement>("words-view"),
  searchView: getElement<HTMLElement>("search-view"),
  ngramsView: getElement<HTMLElement>("ngrams-view"),
  keynessView: getElement<HTMLElement>("keyness-view"),
  scopeAnchor: getElement<HTMLDivElement>("scope-anchor"),
  scopeButton: getElement<HTMLButtonElement>("scope-button"),
  scopeMenu: getElement<HTMLDivElement>("scope-menu"),
  appMenu: getElement<HTMLDivElement>("app-menu"),
  appMenuButton: getElement<HTMLButtonElement>("app-menu-button"),
  appMenuProject: getElement<HTMLSpanElement>("app-menu-project"),
  viewNavigation: getElement<HTMLElement>("view-navigation"),
  projectContext: getElement<HTMLDivElement>("project-context"),
  projectContextName: getElement<HTMLParagraphElement>("project-context-name"),
  projectContextLanguage: getElement<HTMLParagraphElement>("project-context-language"),
  projectContextPath: getElement<HTMLParagraphElement>("project-context-path"),
  menuNewProject: getElement<HTMLButtonElement>("menu-new-project"),
  menuOpenProject: getElement<HTMLButtonElement>("menu-open-project"),
  menuOpenFolderProject: getElement<HTMLButtonElement>("menu-open-folder-project"),
  menuCloseProject: getElement<HTMLButtonElement>("menu-close-project"),
  // The analysis still writes these three summaries, which have no place on the page.
  prepareCockpitSourceCount: document.createElement("span"),
  prepareCockpitCleaningSummary: document.createElement("span"),
  prepareProcessingStatus: document.createElement("span"),
  btnOpenProject: getElement<HTMLButtonElement>("btn-open-project"),
  welcomeStatus: getElement<HTMLDivElement>("welcome-status"),
  recentProjectsList: getElement<HTMLDivElement>("recent-projects-list"),
  projectCreateForm: getElement<HTMLFormElement>("project-create-form"),
  projectCreateRoot: getElement<HTMLElement>("project-create-root"),
  projectCreateChangeRoot: getElement<HTMLButtonElement>("project-create-change-root"),
  projectCreateName: getElement<HTMLInputElement>("project-create-name"),
  projectCreateLanguage: getElement<HTMLSelectElement>("project-create-language"),
  projectCreateDescription: getElement<HTMLInputElement>("project-create-description"),
  projectCreateSources: getElement<HTMLElement>("project-create-sources"),
  projectCreateAddFiles: getElement<HTMLButtonElement>("project-create-add-files"),
  projectCreateAddFolder: getElement<HTMLButtonElement>("project-create-add-folder"),
  projectCreateSourceSummary: getElement<HTMLParagraphElement>("project-create-source-summary"),
  projectCreateSourcesList: getElement<HTMLDivElement>("project-create-sources-list"),
  projectCreateCancel: getElement<HTMLButtonElement>("cancel-project-create-btn"),
  projectCreateConfirm: getElement<HTMLButtonElement>("confirm-project-create-btn"),
  projectLanguageUpgradeModal: getElement<HTMLDialogElement>("project-language-upgrade-modal"),
  projectLanguageUpgradePath: getElement<HTMLParagraphElement>("project-language-upgrade-path"),
  projectLanguageUpgradeSelect: getElement<HTMLSelectElement>("project-language-upgrade-select"),
  projectLanguageUpgradeStatus: getElement<HTMLSpanElement>("project-language-upgrade-status"),
  projectLanguageUpgradeCancel: getElement<HTMLButtonElement>("cancel-project-language-upgrade-btn"),
  projectLanguageUpgradeConfirm: getElement<HTMLButtonElement>("confirm-project-language-upgrade-btn"),

  statusBar: getElement<HTMLElement>("status-bar"),
  menuSaveCorpus: getElement<HTMLButtonElement>("menu-save-corpus"),
  themeToggle: getElement<HTMLButtonElement>("theme-toggle"),
};
