import { subcorpora } from "../prepare/screen/folders.ts";
import { defaultProjectNameFromPath } from "./creation-dialog.ts";

export interface ProjectIntake {
  files: string[];
  folders: string[];
  skipped: number;
}

export function intakeSummary(intake: ProjectIntake): string {
  const count = intake.files.length;
  const groups = subcorpora(intake.files);
  const detail = [...groups.values()].map(group =>
    `${group.name || "Other texts"} (${group.paths.length.toLocaleString()})`).join(", ");
  return `${count.toLocaleString()} ${count === 1 ? "file" : "files"}`
    + (groups.size ? ` in ${groups.size} subcorpora: ${detail}` : "") + "."
    + (intake.skipped ? ` ${intake.skipped.toLocaleString()} ${intake.skipped === 1 ? "file" : "files"} in unsupported formats skipped.` : "");
}

export class IntakeDraft {
  paths: string[] = [];
  intake: ProjectIntake = { files: [], folders: [], skipped: 0 };
  folder = "";
  name = "";
  private explicitFolder = false;
  private suggestedName = "";

  apply(paths: string[], intake: ProjectIntake): void {
    this.paths = paths;
    this.intake = intake;
    if (!this.explicitFolder) this.folder = intake.folders.length === 1 ? intake.folders[0] : "";
    const nextName = this.folder ? defaultProjectNameFromPath(this.folder) : "";
    if (!this.name || this.name === this.suggestedName) this.name = nextName;
    this.suggestedName = nextName;
  }

  chooseFolder(folder: string): void {
    this.folder = folder;
    this.explicitFolder = true;
    if (!this.name || this.name === this.suggestedName) {
      this.suggestedName = defaultProjectNameFromPath(folder);
      this.name = this.suggestedName;
    }
  }
}
