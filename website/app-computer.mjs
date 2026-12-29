/** The application on a computer, for tests that carry a project between it and the browser. */
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { createInterface } from "node:readline";
import { createDefaultCleaningConfig } from "../apps/desktop/src/features/prepare/cleaning/config.ts";
import { makeDocx, storeZip } from "./app-zip.mjs";

export const NOTICE = "Aviso de direitos: coleção inventada";
const TURNS = ["Ana: Bom dia.", "João: Bom dia, Ana.", "Ana: Choveu.", "João: Choveu muito.", "Ana: É verdade.", "João: É."];
/** Texts with folders, accents, labels of speakers and a line that all of them have. */
export const TEXTS = {
  "notícias/São João/ação.txt": `${NOTICE}\nA ação começou às 9h.\nhttps://example.org/1\nFim da ação.`,
  "notícias/manhã.txt": `${NOTICE}\nA manhã de maçãs e pães.\nTable 1`,
  "entrevistas/fala um.txt": [NOTICE, ...TURNS].join("\n"),
  "cartas/página.html": `<p>${NOTICE}</p><p>Página &amp; carta.</p>`,
  "cartas/carta.docx": makeDocx([NOTICE, "Prezada Ana, a carta chegou."]),
  "cartas/removida.txt": "Este texto saiu do projeto.",
};
/** The text that is taken out of the project again. Its file stays in the folder. */
export const REMOVED = "cartas/removida.txt";

/** The commands of the application, answered line by line by the example `project_commands`. */
export function startComputer(program) {
  const child = spawn(program, { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const call = async (command, args) => {
    child.stdin.write(`${JSON.stringify({ command, args })}\n`);
    const { answer, error } = JSON.parse((await lines.next()).value);
    if (error) throw new Error(`${command}: ${error}`);
    return answer;
  };
  return {
    call,
    text: (path, cleaningConfig) => call("read_document_text", { path, cleaningConfig }),
    stop: () => child.stdin.end(),
  };
}

/** The files below a folder, with `/` in their names. */
export async function filesOf(folder) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return Promise.all(entries.filter((entry) => entry.isFile()).map(async (entry) => {
    const path = join(entry.parentPath, entry.name);
    return { name: path.slice(folder.length + 1).replaceAll(sep, "/"), content: new Uint8Array(await readFile(path)) };
  }));
}

/** A folder as a person compresses it, with the folder itself in the file. */
export async function compressed(folder, name, change = (entry) => entry) {
  return storeZip((await filesOf(folder)).map((file) => change({ name: `${name}/${file.name}`, content: file.content })));
}

/** Unpack files into a folder. */
export async function unpack(folder, files) {
  for (const [name, contents] of files) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), contents);
  }
}

/** The texts of a project, on either side. */
export async function sourcesOf(side, rootPath) {
  const { items } = await side.call("query_project_sources_command", {
    rootPath, query: "", statusFilter: null, kindFilter: null, offset: 0, limit: 100,
  });
  return items;
}

/** Change a rule, exclude a line and choose a speaker label, as a person does it in Prepare. */
export async function decide(side, rootPath, { rule, line, label }) {
  const saved = await side.call("read_prepare_settings_command", { rootPath }) ?? createDefaultCleaningConfig();
  const cleaningConfig = { ...saved, [rule]: true };
  await side.call("save_prepare_settings_command", { rootPath, cleaningConfig });
  await side.call("load_project_source_records_command", { rootPath });
  const digest = async () => {
    const report = await side.call("read_prepare_exclusions_command", { rootPath, cleaningConfig });
    return { report, cleaningConfig: { ...cleaningConfig, prepare_exclusions_digest: report.digest } };
  };
  if (line) {
    const { report, cleaningConfig: config } = await digest();
    const former = report.applied.filter(({ sourcePath }) => sourcePath !== line.path)
      .map(({ sourcePath, ranges }) => ({ sourcePath, ranges }));
    await side.call("replace_prepare_exclusions_command", {
      rootPath, cleaningConfig: config, exclusions: [...former, { sourcePath: line.path, ranges: [{ start: line.at, end: line.at }] }],
    });
  }
  if (label) {
    await side.call("replace_speaker_labels_command", {
      rootPath, cleaningConfig: (await digest()).cleaningConfig, labels: [label],
    });
  }
}

/**
 * A project as the application proposes it, in the folder of its texts: one text is out of it, one
 * has an excluded line, one has a speaker label, and a rule is changed.
 */
export async function projectAtHome(computer, home) {
  await unpack(home, Object.entries(TEXTS));
  await computer.call("create_corpus_project_command", {
    request: { rootPath: home, name: "Línguas de São Paulo", language: "pt", description: "Textos inventados." },
  });
  await computer.call("fast_import_project_source_files_command", { rootPath: home, paths: Object.keys(TEXTS).map((name) => join(home, name)) });
  await computer.call("remove_project_source_selection_command", {
    rootPath: home, session: "one", allMatching: false, query: "", excludedIds: [],
    ids: [(await sourcesOf(computer, home)).find(({ path }) => path === join(home, REMOVED)).id],
  });
  await decide(computer, home, {
    rule: "lowercase",
    line: { path: join(home, "notícias/São João/ação.txt"), at: 0 },
    label: { sourcePath: join(home, "entrevistas/fala um.txt"), labels: [{ form: "colon", name: "Ana" }] },
  });
}
