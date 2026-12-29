/**
 * Coordinates project creation, opening, upgrade, and activation.
 *
 * Project activation resets corpus-owned feature state before source inventory and prepared text
 * are loaded for the new root.
 */
import { invoke, open, listen, projectHost, type BrowserProjectRecord, type ProjectHost } from "./ipc";
import { PROJECT_LANGUAGE_UPGRADE_REQUIRED } from "./errors";

import {
  clearStateForLoad,
  loadCorpusFromProjectSources,
  registerFilesForActiveProject,
  registerFolderForActiveProject,
} from "../prepare/corpus/controller";
import { setDisabled } from "../../app/availability";
import { dom } from "../../app/dom";
import { cancelAndWaitForExtraction } from "../prepare/corpus/extraction";
import { closeAppMenu } from "../../app/theme";
import { loadProjectSourcesForActiveProject, projectSourceTotalCount } from "../prepare/sources";
import { state, type ActiveProject } from "../../app/state";
import type { CreateCorpusProjectRequest } from "../../generated/CreateCorpusProjectRequest.js";
import type { ProjectLanguage } from "../../generated/ProjectLanguage.js";
import {
  PROJECT_LANGUAGE_OPTIONS,
  normaliseProjectDescription,
  projectCreationMetadataIsValid,
  projectLanguageFromValue,
  projectLanguageLabel,
} from "./creation-dialog";
import { IntakeDraft, intakeSummary, type ProjectIntake } from "./intake";
import { clearDecisions, loadDecisionsForProject } from "../prepare/cleaning/finder-decisions";
import { createDefaultCleaningConfig } from "../prepare/cleaning/config";
import { readProjectCleaningConfig } from "../prepare/cleaning/project-settings";
import { formatRemovalRuleMigrationSummary } from "../prepare/cleaning/removal-rule-migration.ts";
import { resetWorkbench, refreshAnalyseWorkbench } from "../analyse/workbench";

interface RecentProject {
  name: string;
  rootPath: string;
  lastOpenedAt: string;
}

interface RecentProjectsStore {
  version: 1;
  projects: RecentProject[];
}

const RECENT_PROJECTS_KEY = "corpuswright.recentProjects.v1";
const MAX_RECENT_PROJECTS = 10;
const MISSING_PROJECT_MANIFEST_ERROR = "does not contain a CorpusWright project";

let projectActivationGeneration = 0;
let draft = new IntakeDraft();
let intakeGeneration = 0;
let busy = false;
let choosing = false;
let scanning = false;
/** Files that were dropped are being read by the host. */
let reading = false;
let pendingPaths: string[] = [];
let browserProjectsRenderGeneration = 0;
let projectLanguageUpgradeResolve: ((language: ProjectLanguage | null) => void) | null = null;

function isRecentProject(value: unknown): value is RecentProject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.name === "string" &&
    typeof obj.rootPath === "string" &&
    typeof obj.lastOpenedAt === "string"
  );
}

function readRecentProjects(): RecentProject[] {
  const raw = localStorage.getItem(RECENT_PROJECTS_KEY);
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return [];
    }
    const store = parsed as Record<string, unknown>;
    if (store.version !== 1 || !Array.isArray(store.projects)) {
      return [];
    }
    return store.projects.filter(isRecentProject).slice(0, MAX_RECENT_PROJECTS);
  } catch {
    return [];
  }
}

function writeRecentProjects(projects: RecentProject[]): void {
  const store: RecentProjectsStore = {
    version: 1,
    projects: projects.slice(0, MAX_RECENT_PROJECTS),
  };
  localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(store));
}

function recordRecentProject(project: ActiveProject): void {
  if (projectHost) {
    renderRecentProjects();
    return;
  }
  const now = new Date().toISOString();
  const projects = readRecentProjects().filter((recent) => recent.rootPath !== project.rootPath);
  projects.unshift({
    name: project.name,
    rootPath: project.rootPath,
    lastOpenedAt: now,
  });
  writeRecentProjects(projects);
  renderRecentProjects();
}

function removeRecentProject(rootPath: string): void {
  writeRecentProjects(readRecentProjects().filter((project) => project.rootPath !== rootPath));
  renderRecentProjects();
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissingProjectManifestError(error: unknown): boolean {
  return formatError(error).includes(MISSING_PROJECT_MANIFEST_ERROR);
}

function isProjectLanguageUpgradeRequired(error: unknown): boolean {
  return formatError(error) === PROJECT_LANGUAGE_UPGRADE_REQUIRED;
}

function setWelcomeStatus(message: string, isError = false): void {
  dom.welcomeStatus.textContent = message;
  dom.welcomeStatus.classList.toggle("is-error", isError);
  if (isError && state.activeProject) dom.statusBar.textContent = message;
}

function showWelcome(message = ""): void {
  showProjectStart();
  dom.projectWorkspace.classList.add("hidden");
  dom.menuCloseProject.classList.add("hidden");
  dom.projectContext.classList.add("hidden");
  dom.appMenuProject.textContent = "No project";
  dom.appMenuButton.title = "";
  dom.projectContextName.textContent = "";
  dom.projectContextLanguage.textContent = "";
  dom.projectContextLanguage.title = "";
  dom.projectContextPath.textContent = "";
  resetWorkbench();
  setWelcomeStatus(message);
  renderRecentProjects();
  closeAppMenu();
  projectHost?.onProjectActivated(null);
}

async function activateProject(project: ActiveProject, scanSourceRoot: boolean): Promise<void> {
  const generation = ++projectActivationGeneration;
  const config = await readProjectCleaningConfig(project.rootPath);
  if (generation !== projectActivationGeneration) return;
  clearDecisions();
  state.activeProject = project;
  state.analysisCorpus = null;
  state.activeCleaningConfig = config;
  let decisionMigration;
  try {
    decisionMigration = await loadDecisionsForProject(project.rootPath);
  } catch(error) {
    if (generation === projectActivationGeneration && state.activeProject === project) {
      state.activeProject = null;
      clearDecisions();
      showWelcome(formatError(error));
    }
    throw error;
  }
  if (generation !== projectActivationGeneration || state.activeProject !== project) return;
  hideProjectStart();
  dom.projectWorkspace.classList.remove("hidden");
  dom.menuCloseProject.classList.remove("hidden");
  dom.projectContext.classList.remove("hidden");
  dom.appMenuProject.textContent = project.name;
  dom.appMenuButton.title = project.name;
  dom.projectContextName.textContent = project.name;
  dom.projectContextLanguage.textContent = `Language: ${projectLanguageLabel(project.language)}`;
  const original=project.tokenizerVersion,current=project.currentTokenizerVersion;
  const tokenisation=original&&current?`Project tokenisation version: ${original}. Current analysis version: ${current}.`:"";
  dom.projectContextLanguage.title=tokenisation;
  dom.projectContextPath.textContent = project.rootPath;

  state.projectSources = [];
  state.projectSourceSummary = null;
  state.projectSourceQueryPending = true;
  clearStateForLoad();
  resetWorkbench();
  closeAppMenu();

  await loadProjectSourcesForActiveProject();
  if (scanSourceRoot && project.sourceRoots.length > 0 && projectSourceTotalCount() === 0) {
    await registerFolderForActiveProject(project.sourceRoots[0]);
  } else {
    await loadCorpusFromProjectSources();
    if (projectSourceTotalCount() > 0) {
      dom.statusBar.textContent = `Project opened: ${project.name}`;
    }
  }
  if(original&&current&&original!==current)dom.statusBar.textContent+=` ${tokenisation}`;
  const migrationStatus = formatRemovalRuleMigrationSummary(decisionMigration);
  if (migrationStatus) {
    dom.statusBar.textContent = `${dom.statusBar.textContent} ${migrationStatus}`;
  }
  if (projectHost) {
    dom.projectContextPath.textContent = projectHost.displayLocation(project);
    projectHost.onProjectActivated(project);
  }
}

async function chooseProjectFolder(cancelMessage: string): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
  });
  if (selected === null || Array.isArray(selected)) {
    setWelcomeStatus(cancelMessage);
    return null;
  }
  return selected;
}

function renderLanguageOptions(select: HTMLSelectElement): void {
  select.replaceChildren(
    ...PROJECT_LANGUAGE_OPTIONS.map((language) => {
      const option = document.createElement("option");
      option.value = language;
      option.textContent = projectLanguageLabel(language);
      return option;
    }),
  );
}

/** Disable what cannot answer while files are chosen or inspected, or a project is opened. */
function updateProjectControls(): void {
  for (const control of [dom.projectCreateAddFiles, dom.projectCreateAddFolder]) setDisabled(control, busy || choosing || scanning || reading);
  for (const control of [dom.projectCreateChangeRoot, dom.btnOpenProject, dom.menuNewProject,
    dom.menuOpenProject, dom.menuOpenFolderProject]) setDisabled(control, busy || choosing);
  setDisabled(dom.menuCloseProject, busy);
  const folder = projectHost?.managedStorage ? "browser" : draft.folder;
  dom.projectCreateConfirm.disabled = busy || choosing || scanning || reading || !folder ||
    !projectCreationMetadataIsValid({
      name: dom.projectCreateName.value,
      language: dom.projectCreateLanguage.value,
      folder,
    });
}

function renderDraft(): void {
  dom.projectCreateForm.hidden = !draft.paths.length;
  dom.projectCreateName.value = draft.name;
  dom.projectCreateRoot.textContent = draft.folder || "No folder selected.";
  dom.projectCreateRoot.title = draft.folder;
  dom.projectCreateSourceSummary.textContent = draft.paths.length ? intakeSummary(draft.intake) : "";
  dom.projectCreateSourcesList.replaceChildren();
  if (draft.paths.length) {
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = "Clear selection";
    clear.addEventListener("click", () => {
      resetDraft();
      dom.projectCreateAddFolder.focus();
    });
    dom.projectCreateSourcesList.append(clear);
  }
  dom.projectCreateCancel.hidden = !state.activeProject && !draft.paths.length;
  updateProjectControls();
}

function resetDraft(): void {
  ++intakeGeneration;
  draft = new IntakeDraft();
  pendingPaths = [];
  scanning = false;
  if (projectHost) void projectHost.clearStagedIntake();
  renderLanguageOptions(dom.projectCreateLanguage);
  dom.projectCreateLanguage.prepend(new Option("Select", ""));
  dom.projectCreateLanguage.value = "";
  dom.projectCreateDescription.value = "";
  renderDraft();
}

function showProjectStart(): void {
  resetDraft();
  dom.projectWorkspace.classList.add("hidden");
  dom.welcomeScreen.classList.remove("hidden");
  dom.viewNavigation.inert = true;
  setWelcomeStatus("");
  renderRecentProjects();
  closeAppMenu();
}

function hideProjectStart(): void {
  ++intakeGeneration;
  scanning = false;
  dom.welcomeScreen.classList.add("hidden");
  dom.viewNavigation.inert = false;
}

function cancelProjectStart(): void {
  if (busy) return;
  resetDraft();
  setWelcomeStatus("");
  if (state.activeProject) {
    hideProjectStart();
    dom.projectWorkspace.classList.remove("hidden");
    dom.appMenuButton.focus();
  } else {
    dom.projectCreateAddFolder.focus();
  }
}

async function inspectPaths(paths: string[]): Promise<void> {
  if (busy || !paths.length || dom.welcomeScreen.classList.contains("hidden")) return;
  const next = [...new Set([...pendingPaths, ...paths])];
  pendingPaths = next;
  const generation = ++intakeGeneration;
  scanning = true;
  dom.projectCreateSourceSummary.textContent = "Inspecting files…";
  dom.projectCreateCancel.hidden = false;
  updateProjectControls();
  try {
    const intake = await invoke<ProjectIntake>("inspect_project_intake_command", { paths: next });
    if (generation !== intakeGeneration) return;
    draft.name = dom.projectCreateName.value;
    draft.apply(next, intake);
    renderDraft();
    setWelcomeStatus("");
  } catch (error) {
    if (generation !== intakeGeneration) return;
    pendingPaths = draft.paths;
    renderDraft();
    setWelcomeStatus(formatError(error), true);
  } finally {
    if (generation === intakeGeneration) {
      scanning = false;
      updateProjectControls();
    }
  }
}

async function chooseSources(directory: boolean): Promise<void> {
  if (busy || choosing || scanning) return;
  // Files dropped in the meantime belong to the same draft, and the chosen ones join them.
  const target = draft;
  setChoosing(true);
  try {
    const selected = await open({ directory, multiple: !directory });
    if (target === draft && selected !== null) {
      await inspectPaths(Array.isArray(selected) ? selected : [selected]);
    }
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  } finally {
    setChoosing(false);
  }
}

async function changeProjectFolder(): Promise<void> {
  if (busy || choosing) return;
  setChoosing(true);
  const target = draft;
  try {
    const folder = await chooseProjectFolder("Project folder selection cancelled.");
    if (target !== draft || !folder) return;
    draft.name = dom.projectCreateName.value;
    draft.chooseFolder(folder);
    renderDraft();
    setWelcomeStatus("");
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  } finally {
    setChoosing(false);
  }
}

async function createProject(): Promise<void> {
  if (busy || choosing || scanning || dom.projectCreateConfirm.disabled) return;
  const language = projectLanguageFromValue(dom.projectCreateLanguage.value);
  const rootPath = projectHost?.managedStorage ? projectHost.allocateRoot() : draft.folder;
  if (!language || !rootPath) return;
  const request: CreateCorpusProjectRequest = {
    rootPath,
    name: dom.projectCreateName.value.trim(),
    language,
    description: normaliseProjectDescription(dom.projectCreateDescription.value),
  };
  // Capture the discovered paths, so inspection and import refer to the same files.
  const files = [...draft.intake.files];
  setBusy(true);
  try {
    await cancelAndWaitForExtraction();
    setWelcomeStatus("Creating project…");
    if (projectHost) {
      const made = await projectHost.createProject(request, files);
      if (made) await activateProject(made, false);
      else setWelcomeStatus("Project creation cancelled.");
      if (made) recordRecentProject(made);
      return;
    }
    const project = await invoke<ActiveProject>("create_corpus_project_command", { request });
    await activateProject(project, false);
    recordRecentProject(project);
    if (files.length) await registerFilesForActiveProject(files);
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  } finally {
    setBusy(false);
  }
}

function setChoosing(value: boolean): void {
  choosing = value;
  updateProjectControls();
}

function setBusy(value: boolean): void {
  busy = value;
  dom.welcomeScreen.inert = value;
  updateProjectControls();
}

function updateProjectLanguageUpgradeConfirmState(): void {
  dom.projectLanguageUpgradeConfirm.disabled =
    projectLanguageFromValue(dom.projectLanguageUpgradeSelect.value) === null;
}

function closeProjectLanguageUpgradeDialog(language: ProjectLanguage | null): void {
  if (dom.projectLanguageUpgradeModal.open) dom.projectLanguageUpgradeModal.close();
  const resolve = projectLanguageUpgradeResolve;
  projectLanguageUpgradeResolve = null;
  resolve?.(language);
}

function showProjectLanguageUpgradeDialog(projectPath: string): Promise<ProjectLanguage | null> {
  if (projectLanguageUpgradeResolve) {
    closeProjectLanguageUpgradeDialog(null);
  }
  renderLanguageOptions(dom.projectLanguageUpgradeSelect);
  dom.projectLanguageUpgradeSelect.prepend(new Option("Select", ""));
  dom.projectLanguageUpgradeSelect.value = "";
  dom.projectLanguageUpgradePath.textContent = projectPath;
  dom.projectLanguageUpgradeStatus.textContent = "";
  updateProjectLanguageUpgradeConfirmState();
  dom.projectLanguageUpgradeModal.showModal();
  dom.projectLanguageUpgradeSelect.focus();

  return new Promise((resolve) => {
    projectLanguageUpgradeResolve = resolve;
  });
}

async function upgradeProjectLanguage(path: string): Promise<ActiveProject | null> {
  const language = await showProjectLanguageUpgradeDialog(path);
  if (language === null) {
    setWelcomeStatus("Open project cancelled.");
    return null;
  }
  dom.projectLanguageUpgradeStatus.textContent = "Saving project language…";
  return invoke<ActiveProject>("upgrade_project_language_command", { path, language });
}

async function openProjectFromPath(path: string, scanSourceRoot: boolean): Promise<void> {
  await cancelAndWaitForExtraction();
  let project: ActiveProject | null = null;
  try {
    project = await invoke<ActiveProject>("open_corpus_project_command", { path });
  } catch (error) {
    if (!isProjectLanguageUpgradeRequired(error)) {
      throw error;
    }
    project = await upgradeProjectLanguage(path);
  }
  if (project === null) {
    return;
  }
  await activateProject(project, scanSourceRoot && project.sourceRoots.length > 0);
  recordRecentProject(project);
}

/** Open a project file where projects have no folders. The open project stays until the other is complete. */
async function openProjectFile(host: ProjectHost): Promise<void> {
  const file = await host.chooseProjectFile();
  if (!file) return;
  setBusy(true);
  try {
    setWelcomeStatus("Opening project…");
    const rootPath = await host.openProjectFile(file);
    if (rootPath === null) setWelcomeStatus("Open project cancelled.");
    else await openProjectFromPath(rootPath, false);
  } catch (error) {
    // The project may be in the list by now.
    renderRecentProjects();
    throw error;
  } finally {
    setBusy(false);
  }
}

async function handleOpenProject(): Promise<void> {
  if (busy || choosing) return;
  setChoosing(true);
  try {
    if (projectHost) {
      await openProjectFile(projectHost);
      return;
    }
    const selected = await chooseProjectFolder("Open project cancelled.");
    if (selected === null) return;
    await openProjectAt(selected);
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  } finally {
    setChoosing(false);
  }
}

async function openProjectAt(path: string): Promise<void> {
  if (busy) return;
  setBusy(true);
  try {
    setWelcomeStatus("Opening project…");
    await openProjectFromPath(path, true);
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  } finally {
    setBusy(false);
  }
}

async function handleOpenFolderAsProject(): Promise<void> {
  if (busy || choosing) return;
  setChoosing(true);
  try {
    const selected = await chooseProjectFolder("Open folder as project cancelled.");
    if (selected === null) return;
    setBusy(true);
    try {
      await openProjectFromPath(selected, true);
      return;
    } catch (error) {
      if (!isMissingProjectManifestError(error)) throw error;
    } finally {
      setBusy(false);
    }
    showProjectStart();
    await inspectPaths([selected]);
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  } finally {
    setChoosing(false);
  }
}

async function handleCloseProject(): Promise<void> {
  const generation = ++projectActivationGeneration;
  setBusy(true);
  try {
    await cancelAndWaitForExtraction();
    await invoke("clear_corpus_command");
  } catch (error) {
    dom.statusBar.textContent = `Close project warning: ${formatError(error)}`;
  }
  setBusy(false);
  if (generation !== projectActivationGeneration) return;
  clearDecisions();
  state.activeProject = null;
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
  state.analysisCorpus = null;
  state.activeCleaningConfig = createDefaultCleaningConfig();
  state.projectSources = [];
  state.projectSourceSummary = null;
  state.projectSourceQueryPending = false;
  clearStateForLoad();
  dom.statusBar.textContent = "Ready";
  showWelcome("Project closed.");
}

function formatProjectSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatProjectDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

async function removeBrowserProject(project: BrowserProjectRecord): Promise<void> {
  if (busy || !projectHost) return;
  try {
    const removed = await projectHost.removeProject(project, async () => {
      if (state.activeProject?.rootPath === project.rootPath) await handleCloseProject();
    });
    if (!removed) return;
    setWelcomeStatus("Project removed from this browser.");
    dom.projectCreateAddFolder.focus();
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  }
  renderBrowserProjects();
}

function renderBrowserProjects(): void {
  const host = projectHost;
  if (!host) return;
  const generation = ++browserProjectsRenderGeneration;
  void host.listProjects().then((projects) => {
    if (generation !== browserProjectsRenderGeneration) return;
    dom.recentProjectsList.replaceChildren();
    if (projects.length === 0) {
      const empty = document.createElement("div");
      empty.className = "recent-projects-empty";
      empty.textContent = "No projects in this browser.";
      dom.recentProjectsList.appendChild(empty);
      return;
    }

    for (const project of projects) {
      const row = document.createElement("div");
      row.className = "recent-project-row";

      const openButton = document.createElement("button");
      openButton.type = "button";
      openButton.className = "recent-project-open";
      openButton.addEventListener("click", () => {
        void openProjectAt(project.rootPath);
      });

      const name = document.createElement("span");
      name.className = "recent-project-name";
      name.textContent = project.name;

      const meta = document.createElement("span");
      meta.className = "recent-project-meta";
      meta.textContent = `${formatProjectDate(project.updatedAt)}, ${formatProjectSize(project.totalBytes)}`
        + (project.kept === false ? ", not kept in this browser" : "");
      meta.id = `recent-project-path-${dom.recentProjectsList.childElementCount}`;
      openButton.append(name);
      openButton.setAttribute("aria-describedby", meta.id);

      name.id = `recent-project-name-${dom.recentProjectsList.childElementCount}`;
      const actions = document.createElement("div");
      actions.className = "recent-project-actions";
      for (const [label, act] of [
        ["Download project", () => host.downloadProject(project)],
        ["Remove from this browser", () => removeBrowserProject(project)],
      ] as const) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "recent-project-remove";
        button.textContent = label;
        button.setAttribute("aria-describedby", name.id);
        button.addEventListener("click", () => { void act(); });
        actions.append(button);
      }

      row.append(openButton, meta, actions);
      dom.recentProjectsList.appendChild(row);
    }
  }).finally(() => {
    if (generation === browserProjectsRenderGeneration) dom.btnOpenProject.classList.remove("waits-for-list");
  });
}

function renderRecentProjects(): void {
  if (projectHost) {
    renderBrowserProjects();
    return;
  }
  dom.recentProjectsList.replaceChildren();
  const projects = readRecentProjects();
  if (projects.length === 0) {
    const empty = document.createElement("div");
    empty.className = "recent-projects-empty";
    empty.textContent = "No recent projects yet.";
    dom.recentProjectsList.appendChild(empty);
    return;
  }

  for (const project of projects) {
    const row = document.createElement("div");
    row.className = "recent-project-row";

    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "recent-project-open";
    openButton.addEventListener("click", () => {
      void openProjectAt(project.rootPath);
    });

    const name = document.createElement("span");
    name.className = "recent-project-name";
    name.textContent = project.name;

    const path = document.createElement("span");
    path.className = "recent-project-path";
    path.textContent = project.rootPath;

    path.id = `recent-project-path-${dom.recentProjectsList.childElementCount}`;
    openButton.append(name);
    openButton.setAttribute("aria-describedby", path.id);

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "recent-project-remove";
    removeButton.textContent = "Remove from this list";
    removeButton.addEventListener("click", () => {
      removeRecentProject(project.rootPath);
      dom.recentProjectsList.querySelector<HTMLButtonElement>("button")?.focus();
      if (!dom.recentProjectsList.querySelector("button")) dom.btnOpenProject.focus();
    });

    row.append(openButton, removeButton, path);
    dom.recentProjectsList.appendChild(row);
  }
}

export function initProjectEntry(): void {
  void listen<{ rootPath: string; digest: string | null; projectVersion: number }>("prepare-exclusions-changed", ({ payload }) => {
    const project = state.activeProject;
    if (!project || project.rootPath !== payload.rootPath) return;
    project.projectVersion = payload.projectVersion;
    if (payload.digest) project.prepareExclusionsDigest = payload.digest;
    else delete project.prepareExclusionsDigest;
    refreshAnalyseWorkbench();
  });
  dom.btnOpenProject.addEventListener("click", () => { void handleOpenProject(); });
  dom.menuNewProject.addEventListener("click", () => {
    if (busy || choosing) return;
    showProjectStart();
    dom.projectCreateAddFolder.focus();
  });
  dom.menuOpenProject.addEventListener("click", () => { void handleOpenProject(); });
  dom.menuOpenFolderProject.addEventListener("click", () => { void handleOpenFolderAsProject(); });
  dom.menuCloseProject.addEventListener("click", () => {
    if (!busy) void handleCloseProject();
  });
  dom.projectCreateName.addEventListener("input", updateProjectControls);
  dom.projectCreateLanguage.addEventListener("change", updateProjectControls);
  dom.projectCreateForm.addEventListener("submit", event => {
    event.preventDefault();
    void createProject();
  });
  dom.projectCreateCancel.addEventListener("click", cancelProjectStart);
  dom.projectCreateAddFiles.addEventListener("click", () => { void chooseSources(false); });
  dom.projectCreateAddFolder.addEventListener("click", () => { void chooseSources(true); });
  dom.projectCreateChangeRoot.addEventListener("click", () => { void changeProjectFolder(); });
  const showDrop = (over: boolean) => {
    if (!dom.welcomeScreen.classList.contains("hidden")) dom.projectCreateSources.classList.toggle("over", over);
  };
  void listen("tauri://drag-enter", () => showDrop(true)).catch(() => {});
  void listen("tauri://drag-leave", () => showDrop(false)).catch(() => {});
  void listen<{ paths: string[] }>("tauri://drag-drop", ({ payload }) => {
    showDrop(false);
    void inspectPaths(payload.paths);
  }).catch(() => {});
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !dom.welcomeScreen.classList.contains("hidden")
      && !dom.projectLanguageUpgradeModal.open
      && !busy && !choosing) cancelProjectStart();
  });
  dom.projectLanguageUpgradeSelect.addEventListener("change", () => {
    updateProjectLanguageUpgradeConfirmState();
  });
  dom.projectLanguageUpgradeCancel.addEventListener("click", () => {
    closeProjectLanguageUpgradeDialog(null);
  });
  dom.projectLanguageUpgradeModal.addEventListener("cancel", event => {
    event.preventDefault();
    closeProjectLanguageUpgradeDialog(null);
  });
  dom.projectLanguageUpgradeModal.querySelector("form")!.addEventListener("submit", event => {
    event.preventDefault();
    const language = projectLanguageFromValue(dom.projectLanguageUpgradeSelect.value);
    if (language !== null) closeProjectLanguageUpgradeDialog(language);
  });
  dom.projectLanguageUpgradeConfirm.addEventListener("click", () => {
    const language = projectLanguageFromValue(dom.projectLanguageUpgradeSelect.value);
    if (language === null) {
      dom.projectLanguageUpgradeStatus.textContent = "Project language is required.";
      updateProjectLanguageUpgradeConfirmState();
      return;
    }
    closeProjectLanguageUpgradeDialog(language);
  });

  projectHost?.setupStartScreen((now) => {
    reading = now;
    updateProjectControls();
  });
  const initialRoot = projectHost?.initialProjectRoot() ?? null;
  showWelcome();
  if (initialRoot) {
    void initialRoot.then((root) => {
      if (root && !state.activeProject) void openProjectAt(root);
    });
  }
}
