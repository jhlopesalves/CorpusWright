import type { ProjectSource } from "./ProjectSource.js";
import type { FileRecognition } from "./FileRecognition.js";

export type FileBatchSource = { source: ProjectSource, recognition: FileRecognition | null, };
