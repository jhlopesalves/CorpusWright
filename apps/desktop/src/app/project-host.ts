/** Where the projects are when the application has no folders of the computer, as in a browser. */

export interface BrowserProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  updatedAt: string;
  totalBytes: number;
  fileCount: number;
}
