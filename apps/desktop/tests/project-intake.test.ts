import assert from "node:assert/strict";
import { IntakeDraft, intakeSummary } from "../src/features/project/intake.ts";

const draft = new IntakeDraft();
draft.apply(["/corpus/a.txt"], { files: ["/corpus/a.txt"], folders: [], skipped: 0 });
assert.equal(draft.folder, "");
draft.apply(["/corpus"], { files: ["/corpus/a.txt", "/corpus/b.txt"], folders: ["/corpus"], skipped: 1 });
assert.equal(draft.folder, "/corpus");
assert.equal(draft.name, "corpus");
draft.name = "My corpus";
draft.apply(["/corpus", "/other"], { files: ["/corpus/a.txt", "/other/c.pdf"], folders: ["/corpus", "/other"], skipped: 3 });
assert.equal(draft.folder, "");
assert.equal(draft.name, "My corpus");
draft.chooseFolder("/project");
draft.apply(["/corpus", "/other", "/more"], { files: ["/corpus/a.txt", "/other/c.pdf", "/more/d.docx"], folders: ["/corpus", "/other", "/more"], skipped: 3 });
assert.equal(draft.folder, "/project");
assert.equal(draft.name, "My corpus");
assert.equal(intakeSummary({ files: ["/corpus/a/one.txt", "/corpus/b/two.pdf"], folders: ["/corpus"], skipped: 1 }),
  "2 files in 2 subcorpora: a (1), b (1). 1 file in unsupported formats skipped.");
assert.equal(intakeSummary({ files: [], folders: [], skipped: 2 }), "0 files. 2 files in unsupported formats skipped.");
