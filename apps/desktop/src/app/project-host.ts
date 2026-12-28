/** Where the projects are when the application has no folders of the computer, as in a browser. */

export interface BrowserProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  updatedAt: string;
  totalBytes: number;
  fileCount: number;
}

export interface ProjectHost {
  readonly managedStorage: true;
  setupStartScreen(): void;
  allocateRoot(): string;
  clearStagedIntake(): Promise<void>;
  listProjects(): Promise<BrowserProjectRecord[]>;
  /** Ask, and remove the project. False when the answer was no. */
  removeProject(project: BrowserProjectRecord, close: () => Promise<void>): Promise<boolean>;
  displayLocation(project: { rootPath: string }): string;
  onProjectActivated(project: { rootPath: string } | null): void;
  initialProjectRoot(): Promise<string | null>;
}
