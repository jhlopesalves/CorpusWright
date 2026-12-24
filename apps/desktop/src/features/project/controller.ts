/**
 * Coordinates project creation, opening, upgrade, and activation.
 *
 * Project activation resets corpus-owned feature state before source inventory and prepared text
 * are loaded for the new root.
 */
import { invoke, open, listen } from "./ipc";

import {
  clearStateForLoad,
  loadCorpusFromProjectSources,
  registerFilesForActiveProject,
  registerFolderForActiveProject,
  renderProjectEmptyState,
} from "../prepare/corpus/controller";
import { dom } from "../../app/dom";
import { closeAppMenu } from "../../app/theme";
import { loadProjectSourcesForActiveProject, projectSourceTotalCount } from "../prepare/sources";
import { state, type ActiveProject } from "../../app/state";
import type { CreateCorpusProjectRequest } from "../../generated/CreateCorpusProjectRequest.js";
import type { ProjectLanguage } from "../../generated/ProjectLanguage.js";
import {
  PROJECT_LANGUAGE_OPTIONS,
  bindProjectCreationMetadataControls,
  defaultProjectNameFromPath,
  normaliseProjectDescription,
  projectCreationMetadataIsValid,
  projectLanguageFromValue,
  projectLanguageLabel,
} from "./creation-dialog";
import { clearDecisions, loadDecisionsForProject } from "../prepare/repeated-artifacts/controller";
import { createDefaultCleaningConfig } from "../prepare/cleaning/config";
import { readProjectCleaningConfig } from "../prepare/cleaning/project-settings";
import { syncDraftCustomRemovalsFromConfig } from "../prepare/cleaning/custom-removals";
import { syncInitialSettingsControls } from "../../app/settings-modal";
import { formatRemovalRuleMigrationSummary } from "../prepare/cleaning/removal-rule-migration.ts";
import { resetWorkbench, refreshAnalyseWorkbench } from "../analyse/workbench";
import { updateWordCount } from "../prepare/corpus/word-count";
import { schedulePreviewUpdate } from "../prepare/preview/controller";

interface RecentProject {
  name: string;
  rootPath: string;
  lastOpenedAt: string;
}

interface RecentProjectsStore {
  version: 1;
  projects: RecentProject[];
}

interface ProjectCreationSource {
  kind: "file" | "folder";
  path: string;
}

interface ProjectCreationDialogChoice {
  request: CreateCorpusProjectRequest;
  files: string[];
  folders: string[];
}

interface ProjectCreationDialogOptions {
  allowInitialSources: boolean;
}

const RECENT_PROJECTS_KEY = "corpuswright.recentProjects.v1";
const MAX_RECENT_PROJECTS = 10;
const MISSING_PROJECT_MANIFEST_ERROR = "does not contain a CorpusWright project";
const PROJECT_LANGUAGE_UPGRADE_REQUIRED = "Project language upgrade required.";

let projectActivationGeneration = 0;
let projectCreationRootPath = "";
let projectCreationAllowInitialSources = true;
let pendingProjectCreationSources: ProjectCreationSource[] = [];
let projectCreationResolve: ((choice: ProjectCreationDialogChoice | null) => void) | null = null;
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
  dom.welcomeScreen.classList.remove("hidden");
  dom.projectWorkspace.classList.add("hidden");
  dom.menuCloseProject.classList.add("hidden");
  dom.projectContext.classList.add("hidden");
  dom.appMenuProject.textContent = "No project";
  dom.appMenuButton.title = "";
  dom.projectContextName.textContent = "";
  dom.projectContextLanguage.textContent = "";
  dom.projectContextPath.textContent = "";
  resetWorkbench();
  setWelcomeStatus(message);
  renderRecentProjects();
  closeAppMenu();
}

async function activateProject(project: ActiveProject, scanSourceRoot: boolean): Promise<void> {
  const generation = ++projectActivationGeneration;
  const config = await readProjectCleaningConfig(project.rootPath);
  if (generation !== projectActivationGeneration) return;
  clearDecisions();
  state.activeProject = project;
  state.analysisCorpus = null;
  state.activeCleaningConfig = config;
  syncDraftCustomRemovalsFromConfig(config);
  syncInitialSettingsControls();
  dom.settingsModal.classList.add("hidden");
  dom.customRemovalInput.value = "";
  const decisionMigration = await loadDecisionsForProject(project.rootPath);
  if (generation !== projectActivationGeneration || state.activeProject !== project) return;
  dom.welcomeScreen.classList.add("hidden");
  dom.projectWorkspace.classList.remove("hidden");
  dom.menuCloseProject.classList.remove("hidden");
  dom.projectContext.classList.remove("hidden");
  dom.appMenuProject.textContent = project.name;
  dom.appMenuButton.title = project.name;
  dom.projectContextName.textContent = project.name;
  dom.projectContextLanguage.textContent = `Language: ${projectLanguageLabel(project.language)}`;
  dom.projectContextPath.textContent = project.rootPath;

  state.projectSources = [];
  state.projectSourceSummary = null;
  state.projectSourceQuerySummary = null;
  state.projectSourceQueryPending = true;
  state.sourceSearchQuery = "";
  dom.searchInput.value = "";
  clearStateForLoad();
  renderProjectEmptyState();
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
  const migrationStatus = formatRemovalRuleMigrationSummary(decisionMigration);
  if (migrationStatus) {
    dom.statusBar.textContent = `${dom.statusBar.textContent} ${migrationStatus}`;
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

function renderProjectLanguageOptions(): void {
  renderLanguageOptions(dom.projectCreateLanguage);
  dom.projectCreateLanguage.selectedIndex = -1;
}

function updateProjectCreationConfirmState(): void {
  dom.projectCreateConfirm.disabled = !projectCreationMetadataIsValid({
    name: dom.projectCreateName.value,
    language: dom.projectCreateLanguage.value,
  });
}

function renderProjectCreationSources(): void {
  dom.projectCreateSourcesList.replaceChildren();
  if (!projectCreationAllowInitialSources) {
    dom.projectCreateSourceSummary.textContent = "";
    return;
  }

  const count = pendingProjectCreationSources.length;
  dom.projectCreateSourceSummary.textContent =
    count === 0
      ? "No initial sources selected."
      : `${count.toLocaleString()} initial ${count === 1 ? "source" : "sources"} selected.`;

  for (const source of pendingProjectCreationSources) {
    const row = document.createElement("div");
    row.className = "project-create-source-row";

    const details = document.createElement("div");
    details.className = "project-create-source-path";
    details.title = source.path;
    details.textContent = source.path;

    const kind = document.createElement("span");
    kind.className = "project-create-source-kind";
    kind.textContent = source.kind === "file" ? "File" : "Folder";
    details.appendChild(kind);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary-btn";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      pendingProjectCreationSources = pendingProjectCreationSources.filter(
        (candidate) => candidate.path !== source.path,
      );
      renderProjectCreationSources();
    });

    row.append(details, remove);
    dom.projectCreateSourcesList.appendChild(row);
  }
}

function addProjectCreationSources(kind: ProjectCreationSource["kind"], paths: string[]): void {
  if (!projectCreationAllowInitialSources) {
    return;
  }

  const existing = new Set(pendingProjectCreationSources.map((source) => source.path));
  for (const path of paths) {
    if (existing.has(path)) {
      continue;
    }
    existing.add(path);
    pendingProjectCreationSources.push({ kind, path });
  }
  renderProjectCreationSources();
}

async function chooseProjectCreationFiles(): Promise<void> {
  const selected = await open({
    directory: false,
    multiple: true,
  });
  if (selected === null) {
    return;
  }
  addProjectCreationSources("file", Array.isArray(selected) ? selected : [selected]);
}

async function chooseProjectCreationFolder(): Promise<void> {
  const selected = await open({
    directory: true,
    multiple: false,
  });
  if (selected === null || Array.isArray(selected)) {
    return;
  }
  addProjectCreationSources("folder", [selected]);
}

function resetProjectCreationDialog(rootPath: string, options: ProjectCreationDialogOptions): void {
  projectCreationRootPath = rootPath;
  projectCreationAllowInitialSources = options.allowInitialSources;
  pendingProjectCreationSources = [];
  dom.projectCreateSources.classList.toggle("hidden", !projectCreationAllowInitialSources);
  dom.projectCreateName.value = defaultProjectNameFromPath(rootPath);
  renderProjectLanguageOptions();
  dom.projectCreateDescription.value = "";
  dom.projectCreateStatus.textContent = "";
  renderProjectCreationSources();
  updateProjectCreationConfirmState();
}

function selectedProjectCreationChoice(): ProjectCreationDialogChoice | null {
  const language = projectLanguageFromValue(dom.projectCreateLanguage.value);
  if (
    !projectCreationMetadataIsValid({
      name: dom.projectCreateName.value,
      language: dom.projectCreateLanguage.value,
    }) ||
    language === null
  ) {
    dom.projectCreateStatus.textContent = "Project name and language are required.";
    updateProjectCreationConfirmState();
    return null;
  }

  const files = projectCreationAllowInitialSources
    ? pendingProjectCreationSources
        .filter((source) => source.kind === "file")
        .map((source) => source.path)
    : [];
  const folders = projectCreationAllowInitialSources
    ? pendingProjectCreationSources
        .filter((source) => source.kind === "folder")
        .map((source) => source.path)
    : [];
  const request: CreateCorpusProjectRequest = {
    rootPath: projectCreationRootPath,
    name: dom.projectCreateName.value.trim(),
    language,
    description: normaliseProjectDescription(dom.projectCreateDescription.value),
  };

  return { request, files, folders };
}

function closeProjectCreationDialog(choice: ProjectCreationDialogChoice | null): void {
  dom.projectCreateModal.classList.add("hidden");
  const resolve = projectCreationResolve;
  projectCreationResolve = null;
  resolve?.(choice);
}

function showProjectCreationDialog(
  rootPath: string,
  options: ProjectCreationDialogOptions = { allowInitialSources: true },
): Promise<ProjectCreationDialogChoice | null> {
  if (projectCreationResolve) {
    closeProjectCreationDialog(null);
  }
  resetProjectCreationDialog(rootPath, options);
  dom.projectCreateModal.classList.remove("hidden");
  dom.projectCreateName.focus();

  return new Promise((resolve) => {
    projectCreationResolve = resolve;
  });
}

function updateProjectLanguageUpgradeConfirmState(): void {
  dom.projectLanguageUpgradeConfirm.disabled =
    projectLanguageFromValue(dom.projectLanguageUpgradeSelect.value) === null;
}

function closeProjectLanguageUpgradeDialog(language: ProjectLanguage | null): void {
  dom.projectLanguageUpgradeModal.classList.add("hidden");
  const resolve = projectLanguageUpgradeResolve;
  projectLanguageUpgradeResolve = null;
  resolve?.(language);
}

function showProjectLanguageUpgradeDialog(projectPath: string): Promise<ProjectLanguage | null> {
  if (projectLanguageUpgradeResolve) {
    closeProjectLanguageUpgradeDialog(null);
  }
  renderLanguageOptions(dom.projectLanguageUpgradeSelect);
  dom.projectLanguageUpgradeSelect.selectedIndex = -1;
  dom.projectLanguageUpgradePath.textContent = projectPath;
  dom.projectLanguageUpgradeStatus.textContent = "";
  updateProjectLanguageUpgradeConfirmState();
  dom.projectLanguageUpgradeModal.classList.remove("hidden");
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

async function importInitialProjectSources(choice: ProjectCreationDialogChoice): Promise<void> {
  if (choice.files.length > 0) {
    await registerFilesForActiveProject(choice.files);
  }
  for (const folder of choice.folders) {
    await registerFolderForActiveProject(folder);
  }
}

async function openProjectFromPath(path: string, scanSourceRoot: boolean): Promise<void> {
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
  recordRecentProject(project);
  await activateProject(project, scanSourceRoot && project.sourceRoots.length > 0);
}

async function handleNewProject(): Promise<void> {
  const selected = await chooseProjectFolder("New project cancelled.");
  if (selected === null) {
    return;
  }
  const choice = await showProjectCreationDialog(selected);
  if (choice === null) {
    setWelcomeStatus("New project cancelled.");
    return;
  }

  try {
    setWelcomeStatus("Creating project…");
    const project = await invoke<ActiveProject>("create_corpus_project_command", { request: choice.request });
    recordRecentProject(project);
    await activateProject(project, false);
    await importInitialProjectSources(choice);
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  }
}

async function handleOpenProject(): Promise<void> {
  const selected = await chooseProjectFolder("Open project cancelled.");
  if (selected === null) {
    return;
  }

  try {
    setWelcomeStatus("Opening project…");
    await openProjectFromPath(selected, true);
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  }
}

async function handleOpenFolderAsProject(): Promise<void> {
  const selected = await chooseProjectFolder("Open folder as project cancelled.");
  if (selected === null) {
    return;
  }

  try {
    setWelcomeStatus("Opening project…");
    await openProjectFromPath(selected, true);
    return;
  } catch (error) {
    if (!isMissingProjectManifestError(error)) {
      setWelcomeStatus(formatError(error), true);
      return;
    }
  }

  const choice = await showProjectCreationDialog(selected, { allowInitialSources: false });
  if (choice === null) {
    setWelcomeStatus("Open folder as project cancelled.");
    return;
  }

  try {
    setWelcomeStatus("Creating project metadata…");
    const project = await invoke<ActiveProject>("initialise_folder_as_corpus_project_command", {
      request: choice.request,
    });
    recordRecentProject(project);
    await activateProject(project, true);
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  }
}

async function handleRecentProjectOpen(project: RecentProject): Promise<void> {
  try {
    setWelcomeStatus("Opening project…");
    await openProjectFromPath(project.rootPath, true);
  } catch (error) {
    setWelcomeStatus(formatError(error), true);
  }
}

async function handleCloseProject(): Promise<void> {
  const generation = ++projectActivationGeneration;
  try {
    await invoke("clear_corpus_command");
  } catch (error) {
    dom.statusBar.textContent = `Close project warning: ${formatError(error)}`;
  }
  if (generation !== projectActivationGeneration) return;
  clearDecisions();
  state.activeProject = null;
  window.dispatchEvent(new Event("corpuswright:prepare-loaded"));
  state.analysisCorpus = null;
  state.activeCleaningConfig = createDefaultCleaningConfig();
  syncDraftCustomRemovalsFromConfig(state.activeCleaningConfig);
  syncInitialSettingsControls();
  dom.settingsModal.classList.add("hidden");
  dom.customRemovalInput.value = "";
  state.projectSources = [];
  state.projectSourceSummary = null;
  state.projectSourceQuerySummary = null;
  state.projectSourceQueryPending = false;
  state.sourceSearchQuery = "";
  dom.searchInput.value = "";
  clearStateForLoad();
  dom.corpusSummary.replaceChildren();
  dom.statusBar.textContent = "Ready";
  showWelcome("Project closed.");
}

function renderRecentProjects(): void {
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
      handleRecentProjectOpen(project);
    });

    const name = document.createElement("span");
    name.className = "recent-project-name";
    name.textContent = project.name;

    const path = document.createElement("span");
    path.className = "recent-project-path";
    path.textContent = project.rootPath;

    openButton.append(name, path);

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "recent-project-remove";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", () => {
      removeRecentProject(project.rootPath);
    });

    row.append(openButton, removeButton);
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
    void updateWordCount();
    schedulePreviewUpdate(150);
    refreshAnalyseWorkbench();
  });
  dom.btnNewProject.addEventListener("click", () => {
    handleNewProject();
  });
  dom.btnOpenProject.addEventListener("click", () => {
    handleOpenProject();
  });
  dom.btnOpenFolderProject.addEventListener("click", () => {
    handleOpenFolderAsProject();
  });
  dom.menuNewProject.addEventListener("click", () => {
    handleNewProject();
  });
  dom.menuOpenProject.addEventListener("click", () => {
    handleOpenProject();
  });
  dom.menuOpenFolderProject.addEventListener("click", () => {
    handleOpenFolderAsProject();
  });
  dom.menuCloseProject.addEventListener("click", () => {
    handleCloseProject();
  });
  bindProjectCreationMetadataControls(
    {
      name: dom.projectCreateName,
      language: dom.projectCreateLanguage,
      confirm: dom.projectCreateConfirm,
      cancel: dom.projectCreateCancel,
      status: dom.projectCreateStatus,
    },
    () => {
      const choice = selectedProjectCreationChoice();
      if (choice) closeProjectCreationDialog(choice);
    },
    () => closeProjectCreationDialog(null),
  );
  dom.projectLanguageUpgradeSelect.addEventListener("change", () => {
    updateProjectLanguageUpgradeConfirmState();
  });
  dom.projectCreateAddFiles.addEventListener("click", () => {
    chooseProjectCreationFiles();
  });
  dom.projectCreateAddFolder.addEventListener("click", () => {
    chooseProjectCreationFolder();
  });
  dom.projectCreateCloseTop.addEventListener("click", () => {
    closeProjectCreationDialog(null);
  });
  dom.projectLanguageUpgradeCancel.addEventListener("click", () => {
    closeProjectLanguageUpgradeDialog(null);
  });
  dom.projectLanguageUpgradeCloseTop.addEventListener("click", () => {
    closeProjectLanguageUpgradeDialog(null);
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

  showWelcome();
}
