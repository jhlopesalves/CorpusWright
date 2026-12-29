/** Project files: one `.zip` with the texts and the decisions, for another browser or the desktop. */
import { sanitizeFolderName } from "../features/project/folder-name";
import { MOST_BYTES, MOST_FILES } from "./intake";
import { shown } from "./long-work";
import {
  DOWNLOAD_CANCELLED, PROJECT_FILE_COMMAND, projectIdFromRoot, type Archive, type OpenedFile,
} from "./messages";
import { hideNotOpened, showNotOpened } from "./notices";
import { choose, download } from "./transfer";
import { askProject, cancelImport, decided, invoke } from "./workers";

const PROGRESS = "project-file-progress";

export async function chooseProjectFile(): Promise<File | null> {
  return (await choose({ accept: ".zip" }))[0] ?? null;
}

/** Bring the project of a file into this browser. The answer is its folder. */
export async function openProjectFile(file: File): Promise<string> {
  const limits = { texts: MOST_FILES, bytes: MOST_BYTES };
  const { rootPath, pdfFiles } = await shown("Opening project file", PROGRESS, cancelImport,
    () => askProject<OpenedFile>({ kind: "openFile", file, limits }));
  hideNotOpened();
  showNotOpened(pdfFiles, []);
  return rootPath;
}

const twoDigits = (number: number) => String(number).padStart(2, "0");
function localTime(now = new Date()): string {
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(twoDigits).join("");
  return `${day}_${[now.getHours(), now.getMinutes(), now.getSeconds()].map(twoDigits).join("")}`;
}

/** Save a project as a file, with every decision made before this moment. The answer is its name. */
export async function downloadProject(project: { rootPath: string; name: string }): Promise<string> {
  const { rootPath } = project;
  const projectId = projectIdFromRoot(rootPath);
  if (!projectId) throw Error("The project has no folder.");
  const folder = sanitizeFolderName(project.name);
  let left = false;
  const cancel = () => {
    left = true;
    void invoke("cancel_project_file_command");
  };
  const { archive } = await shown("Downloading project", PROGRESS, cancel, async () => {
    await decided();
    await askProject({ kind: "lend", projectId });
    try {
      if (left) throw Error(DOWNLOAD_CANCELLED);
      return await invoke<Archive>(PROJECT_FILE_COMMAND, { rootPath, folder, time: localTime() });
    } finally {
      await askProject({ kind: "takeBack", projectId });
    }
  });
  download(archive, `${folder}.zip`, "application/zip");
  return `${folder}.zip`;
}
