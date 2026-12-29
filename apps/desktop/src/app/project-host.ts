/** Where the projects are when the application has no folders of the computer, as in a browser. */
import type { ActiveProject } from "../generated/ActiveProject";
import type { CreateCorpusProjectRequest } from "../generated/CreateCorpusProjectRequest";

export interface BrowserProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  updatedAt: string;
  totalBytes: number;
  fileCount: number;
  /** False for a project that is only in memory. */
  kept?: boolean;
}

export interface ProjectHost {
  readonly managedStorage: true;
  /** `reading` is called when files that were dropped begin to be read, and when they have been. */
  setupStartScreen(reading: (now: boolean) => void): void;
  /** Make a project with its files. Null when the person cancels it, and then nothing was made. */
  createProject(request: CreateCorpusProjectRequest, files: string[]): Promise<ActiveProject | null>;
  /** The project file that the person chooses. */
  chooseProjectFile(): Promise<File | null>;
  /** Bring the project of a file in, and give its folder. Null when the person cancels it. */
  openProjectFile(file: File): Promise<string | null>;
  downloadProject(project: { rootPath: string; name: string }): Promise<void>;
  allocateRoot(): string;
  clearStagedIntake(): Promise<void>;
  listProjects(): Promise<BrowserProjectRecord[]>;
  /** Ask, and remove the project. False when the answer was no. */
  removeProject(project: BrowserProjectRecord, close: () => Promise<void>): Promise<boolean>;
  displayLocation(project: { rootPath: string }): string;
  onProjectActivated(project: { rootPath: string; name: string } | null): void;
  initialProjectRoot(): Promise<string | null>;
}
