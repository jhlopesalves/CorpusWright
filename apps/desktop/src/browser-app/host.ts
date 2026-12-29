import { dom } from "../app/dom";
import type { BrowserProjectRecord, ProjectHost } from "../app/project-host";
import "./browser-app.css";
import type { ActiveProject } from "../generated/ActiveProject";
import { droppedFiles, ReadingCancelled, stageFiles } from "./intake";
import * as journal from "./journal";
import { bringFiles } from "./long-work";
import { DOWNLOAD_CANCELLED, IMPORT_CANCELLED, projectFolder, projectIdFromRoot, STORAGE_EVENT, type StorageState } from "./messages";
import { hideNotOpened, initNotices, placeOfProject, projectShown, showStorage } from "./notices";
import { chooseProjectFile, downloadProject, openProjectFile } from "./project-files";
import { askProject, emit, subscribe } from "./workers";

let dragDepth = 0;
/** One drop after another. */
let drops: Promise<void> = Promise.resolve();
let dropping = 0;
/** What the storage said last. */
let storage: StorageState | null = null;

function wireDropZone(reading: (now: boolean) => void): void {
  const zone = dom.projectCreateSources;
  zone.addEventListener("dragenter", (event) => {
    event.preventDefault();
    dragDepth += 1;
    if (dragDepth === 1) emit("tauri://drag-enter", undefined);
  });
  zone.addEventListener("dragover", (event) => event.preventDefault());
  zone.addEventListener("dragleave", (event) => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) emit("tauri://drag-leave", undefined);
  });
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    emit("tauri://drag-leave", undefined);
    if (!event.dataTransfer) return;
    // What was dropped can be asked for only during the event.
    const files = droppedFiles(event.dataTransfer);
    files.catch(() => undefined);
    dropping += 1;
    reading(true);
    drops = drops.then(async () => {
      try {
        const staged = await stageFiles(await files);
        if (staged) emit("tauri://drag-drop", { paths: staged.folders.length > 0 ? staged.folders : staged.paths });
      } catch (error) {
        if (error instanceof ReadingCancelled) return;
        dom.welcomeStatus.textContent = error instanceof Error ? error.message : String(error);
        dom.welcomeStatus.classList.add("is-error");
      } finally {
        dropping -= 1;
        reading(dropping > 0);
      }
    });
  });
  // Anywhere else the browser would open the file in the place of the application.
  for (const name of ["dragover", "drop"]) window.addEventListener(name, (event) => event.preventDefault());
}

/** Ask before a project is removed, in a dialogue like the others of the application. */
function askRemoval(name: string): Promise<boolean> {
  const dialogue = document.createElement("dialog");
  dialogue.className = "pdf-dialog project-language-dialog";
  dialogue.id = "remove-project-dialog";
  dialogue.setAttribute("aria-labelledby", "remove-project-title");
  dialogue.setAttribute("aria-describedby", "remove-project-description");
  dialogue.innerHTML = `<form method="dialog">
    <h2 id="remove-project-title">Remove from this browser</h2>
    <p class="pdf-path"></p>
    <p id="remove-project-description" class="pdf-lead">The texts and the decisions of this project are deleted from this browser. A deleted project cannot be restored.</p>
    <footer><button class="pdf-plain" value="cancel">Cancel</button><button class="pdf-primary" value="remove">Remove project</button></footer>
  </form>`;
  dialogue.querySelector(".pdf-path")!.textContent = name;
  document.body.append(dialogue);
  dialogue.showModal();
  dialogue.querySelector<HTMLButtonElement>('[value="cancel"]')!.focus();
  return new Promise((resolve) => {
    dialogue.addEventListener("close", () => {
      dialogue.remove();
      resolve(dialogue.returnValue === "remove");
    }, { once: true });
  });
}

/** The download of the open project, in sight on every screen. */
const downloadButton = document.createElement("button");
downloadButton.id = "download-project";
downloadButton.type = "button";
downloadButton.className = "frame-download";
downloadButton.hidden = true;
downloadButton.innerHTML = `<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <path d="M10 3v9.5M6 8.8l4 3.9 4-3.9M3.5 13.5V17h13v-3.5"/></svg><span>Download project</span>`;
let openProject: { rootPath: string; name: string } | null = null;
let downloading = false;

function say(message: string, isError = false): void {
  const starting = !dom.welcomeScreen.classList.contains("hidden");
  const line = starting ? dom.welcomeStatus : dom.statusBar;
  line.textContent = message;
  if (starting) line.classList.toggle("is-error", isError);
}

async function downloadShown(project: { rootPath: string; name: string }): Promise<void> {
  // One file after another. The browser asks the person about several at once.
  if (downloading) return;
  downloading = true;
  downloadButton.disabled = true;
  try {
    say(`Project written to ${await downloadProject(project)}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    say(message, message !== DOWNLOAD_CANCELLED);
  } finally {
    downloading = false;
    downloadButton.disabled = false;
  }
}

function showInAddress(projectId: string | null): void {
  const hash = projectId ? `#project=${encodeURIComponent(projectId)}` : "";
  if (location.hash === hash || (!projectId && !location.hash.startsWith("#project="))) return;
  history.replaceState(null, "", `${location.pathname}${location.search}${hash}`);
}

export function createBrowserProjectHost(): ProjectHost {
  return {
    managedStorage: true,

    setupStartScreen(reading): void {
      const heading = document.getElementById("recent-projects-title")!;
      heading.textContent = "Projects in this browser";
      const note = document.createElement("p");
      note.id = "browser-storage-note";
      note.className = "browser-storage-note";
      note.textContent =
        "Projects are kept in this browser and are not uploaded. Clearing the browser's data removes them.";
      heading.after(note);

      dom.projectCreateSources.querySelector("p:not(.project-drop-title)")!.textContent =
        "Plain text, HTML and Word files. Subfolders define subcorpora. Source files stay in this browser and are not uploaded.";
      dom.projectCreateForm.querySelector<HTMLElement>(".project-folder")!.hidden = true;
      dom.menuOpenFolderProject.classList.add("hidden");
      dom.menuOpenProject.textContent = "Open project file";
      dom.btnOpenProject.textContent = "Open project file";
      // The list comes after the page and moves the button below it. A press in that moment would be lost.
      dom.btnOpenProject.classList.add("waits-for-list");

      initNotices();
      document.getElementById("settings-button")!.before(downloadButton);
      downloadButton.addEventListener("click", () => { if (openProject) void downloadShown(openProject); });
      wireDropZone(reading);
      subscribe(STORAGE_EVENT, ({ payload }) => {
        storage = payload as StorageState;
        journal.storageSaid(storage);
        showStorage(storage);
      });
    },

    async createProject(request, files): Promise<ActiveProject | null> {
      try {
        return await bringFiles(() => askProject<ActiveProject>({ kind: "create", request, files }));
      } catch (error) {
        if (error === IMPORT_CANCELLED) return null;
        throw error;
      }
    },

    chooseProjectFile,

    async openProjectFile(file): Promise<string | null> {
      try {
        return await openProjectFile(file);
      } catch (error) {
        if (error === IMPORT_CANCELLED) return null;
        throw error;
      }
    },

    downloadProject: downloadShown,

    allocateRoot: () => projectFolder(crypto.randomUUID()),

    async clearStagedIntake(): Promise<void> {
      hideNotOpened();
      await askProject({ kind: "clearIntake" }).catch(() => undefined);
    },

    async listProjects(): Promise<BrowserProjectRecord[]> {
      const projects = await askProject<BrowserProjectRecord[]>({ kind: "list" });
      if (storage?.status !== "unavailable") journal.leaveOnly(projects.map(({ id }) => id));
      return projects;
    },

    async removeProject(project, close): Promise<boolean> {
      if (!await askRemoval(project.name)) return false;
      await close();
      await askProject({ kind: "remove", projectId: project.id });
      journal.forget(project.id);
      return true;
    },

    displayLocation: placeOfProject,

    onProjectActivated(project): void {
      openProject = project;
      downloadButton.hidden = project === null;
      const projectId = project && projectIdFromRoot(project.rootPath);
      projectShown(projectId);
      showInAddress(projectId);
    },

    async initialProjectRoot(): Promise<string | null> {
      const projectId = location.hash.match(/^#project=([^&]+)$/)?.[1];
      return projectId ? projectFolder(decodeURIComponent(projectId)) : null;
    },
  };
}
