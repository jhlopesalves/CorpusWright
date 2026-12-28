/**
 * One project in the folder of a computer and in the browser, carried from each to the other.
 *
 * Both ends run the same commands. Whatever the path of the project file, the texts, the decisions
 * and every number must be the same on the other side.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  compressed, decide, NOTICE, projectAtHome, REMOVED, sourcesOf, startComputer, TEXTS, unpack,
} from "../../../website/app-computer.mjs";
import { readZip } from "../../../website/app-zip.mjs";

const [nativeBin, bindingPath, wasmPath] = process.argv.slice(2);
if (!nativeBin || !bindingPath || !wasmPath) {
  throw new Error("Usage: node project-exchange.mjs NATIVE_COMMANDS BINDING WASM");
}
const { default: init, BrowserAppWorkspace } = await import(pathToFileURL(bindingPath).href);
await init({ module_or_path: await readFile(wasmPath) });
const LIMITS = { texts: 5_000, bytes: 30_000_000 };

const base = await realpath(await mkdtemp(join(tmpdir(), "cw-exchange-")));

const computer = startComputer(nativeBin);

const engine = new BrowserAppWorkspace();
const browser = {
  async call(command, args) {
    try {
      return JSON.parse(engine.command(command, JSON.stringify(args), "2026-12-27T00:00:00Z"));
    } catch (error) {
      throw new Error(`${command}: ${error}`);
    }
  },
  text: async (path, cleaningConfig) => engine.read_document_text(path, JSON.stringify(cleaningConfig), true),
};

let works = 0;
/** Open a file in the browser, or leave it after some steps. The answer has the names of the PDF files. */
function openFile(bytes, root, leaveAfter = Infinity) {
  const id = ++works;
  let read = 0;
  engine.begin_open_file(id, {
    size: bytes.length,
    read(from, length) { read += length; return bytes.slice(from, from + length); },
  }, root, LIMITS.texts, LIMITS.bytes);
  for (let steps = 1; ; steps += 1) {
    const answer = engine.step_work(id);
    if (answer !== undefined) return { steps, read, pdfFiles: JSON.parse(answer) };
    if (steps < leaveAfter) continue;
    engine.drop_work(id);
    return null;
  }
}

function work(command, args) {
  const id = ++works;
  engine.begin_work(id, command, JSON.stringify(args), "");
  while (engine.step_work(id) === undefined);
  return id;
}

const writeFileOf = (rootPath, folder) =>
  engine.take_archive(work("write_project_file_command", { rootPath, folder, time: "20261228_140506" }));

const browserFiles = (folder = "/") => JSON.parse(engine.list_files(folder)).sort();
/** Everything that a person sees of a project, with the names of the texts from the project. */
async function stateOf(side, rootPath) {
  const { name, language, description, projectVersion } = await side.call("open_corpus_project_command", { path: rootPath });
  const cleaningConfig = await side.call("read_prepare_settings_command", { rootPath });
  const { digest, ...exclusions } = await side.call("read_prepare_exclusions_command", { rootPath, cleaningConfig });
  assert.ok(digest, "the project has exclusions");
  cleaningConfig.prepare_exclusions_digest = digest;
  const { corpusVersion } = await side.call("load_project_source_records_command", { rootPath });
  const paths = (await sourcesOf(side, rootPath)).map(({ path }) => path);
  const counted = { sourcePaths: paths, corpusVersion, cleaningConfig };
  const texts = {};
  for (const path of paths) texts[path] = await side.text(path, cleaningConfig);
  const { buildDurationMs: _, ...overview } = await side.call("build_analysis_corpus_command", {
    request: { indices: null, corpusVersion, buildSignature: "exchange", cleaningConfig },
  });
  const words = await side.call("query_frequency_list_command", {
    cleaningConfig,
    query: {
      selection: { allDocuments: true, ids: [], excludedIds: [] }, query: "", matchMode: "contains", minimumFrequency: 1,
      tokenClass: "all", hideStopwords: false, groupBy: "surface", caseFold: true, language: "pt", posFilter: null,
      sortKey: "frequency", sortDirection: "desc", offset: 0, limit: 500,
    },
  });
  const { prepare_exclusions_digest: __, ...settings } = cleaningConfig;
  const state = {
    name, language, description, projectVersion, settings, exclusions, texts, overview, words,
    summaries: await side.call("preparation_text_summaries_command", { ...counted, exclusions: [] }),
    labels: await side.call("speaker_labels_command", counted),
    groups: await side.call("query_document_groups_command", { cleaningConfig }),
    sources: (await sourcesOf(side, rootPath)),
  };
  return shared(state, rootPath);
}

const byText = (a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
/** What belongs to one copy of a project: its numbers for the texts, and the times of the files. */
const OF_THE_COPY = new Set([
  "id", "sourceId", "documentId", "processingConfigSignature", "builtAt", "buildSignature", "added_at", "modified_at", "last_checked_at",
]);
/**
 * The same names on both sides, and no order that comes from the folder of the project. The last
 * digit of a sum depends on that order.
 */
function shared(value, root) {
  if (typeof value === "number") return Number(value.toPrecision(12));
  if (typeof value === "string") return value.replaceAll("\\", "/").replaceAll(`${root}/`, "").replaceAll(/^sources\//g, "");
  if (Array.isArray(value)) return value.map((item) => shared(item, root)).sort(byText);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !OF_THE_COPY.has(key))
    .map(([key, item]) => [shared(key, root), shared(item, root)]).sort(byText));
}

try {
  const home = join(base, "Línguas");
  await projectAtHome(computer, home);
  const atHome = await stateOf(computer, home);
  assert.equal(Object.keys(atHome.texts).length, Object.keys(TEXTS).length - 1);
  assert.ok(!(REMOVED in atHome.texts));
  assert.equal(atHome.texts["notícias/São João/ação.txt"], "a ação começou às 9h.\nhttps://example.org/1\nfim da ação.");
  assert.equal(atHome.words.items.find(({ token }) => token === "ana").frequency, 2, "her label is not counted");

  // The folder is compressed by hand, and opened in the browser. A file that is left in the middle
  // leaves nothing.
  const former = browserFiles();
  const byHand = (folder, change) => compressed(folder, "Línguas", change);
  const packed = await byHand(home);
  const root = "/projects/from-home";
  const { steps, read, pdfFiles } = openFile(packed, root);
  assert.deepEqual(pdfFiles, []);
  assert.ok(steps > Object.keys(TEXTS).length - 1, "a step for each text");
  assert.deepEqual(await stateOf(browser, root), atHome, "from the computer to the browser");
  for (let left = 1; left < steps; left += 1) {
    assert.equal(openFile(packed, "/projects/left", left), null);
    assert.deepEqual(browserFiles("/projects/left"), [], `the files after ${left} steps`);
  }

  // The same folder as Windows records and compresses it.
  const windows = (path) => `\\\\?\\C:\\Aulas\\Línguas${path.replaceAll("/", "\\")}`;
  const fromWindows = await byHand(home, ({ name, content }) => ({
    name: name.replaceAll("/", "\\"),
    content: !/(project|sources)\.json$/.test(name) ? content : JSON.stringify(
      JSON.parse(new TextDecoder().decode(content)),
      (_, value) => (typeof value === "string" && value.startsWith(home) ? windows(value.slice(home.length)) : value),
    ),
  }));
  assert.ok(new TextDecoder().decode(fromWindows).includes("C:\\\\Aulas"), "the paths are those of Windows");
  openFile(fromWindows, "/projects/from-windows");
  assert.deepEqual(await stateOf(browser, "/projects/from-windows"), atHome, "from Windows to the browser");

  // In the browser: another rule, another excluded line and another text.
  engine.seed_file("/intake/batch-1/cartas/à noite.txt", new TextEncoder().encode(`${NOTICE}\nÀ noite, silêncio.`));
  work("fast_import_project_source_files_command", { rootPath: root, paths: ["/intake/batch-1/cartas/à noite.txt"] });
  await decide(browser, root, { rule: "remove_url_only_lines", line: { path: `${root}/sources/notícias/manhã.txt`, at: 0 } });
  const inBrowser = await stateOf(browser, root);
  assert.equal(inBrowser.texts["notícias/São João/ação.txt"], "a ação começou às 9h.\nfim da ação.");
  assert.equal(inBrowser.texts["notícias/manhã.txt"], "a manhã de maçãs e pães.\ntable 1");
  assert.equal(Object.keys(inBrowser.texts).length, Object.keys(TEXTS).length);

  // Its file unpacks into a project of the computer, wherever that is.
  const carried = writeFileOf(root, "Línguas de São Paulo");
  await unpack(join(base, "aula"), readZip(carried));
  const school = join(base, "aula", "Línguas de São Paulo");
  assert.deepEqual(await stateOf(computer, school), inBrowser, "from the browser to the computer");
  // It goes on there, and comes back.
  await decide(computer, school, { rule: "remove_figure_table_captions" });
  const atSchool = await stateOf(computer, school);
  assert.equal(atSchool.texts["notícias/manhã.txt"], "a manhã de maçãs e pães.\n");
  openFile(await byHand(school), "/projects/back");
  assert.deepEqual(await stateOf(browser, "/projects/back"), atSchool, "and back to the browser");
  // From one browser to another.
  openFile(writeFileOf("/projects/back", "x"), "/projects/another");
  assert.deepEqual(await stateOf(browser, "/projects/another"), atSchool, "from one browser to another");

  // A refused file leaves nothing, and says why. So does one whose decisions cannot be read.
  const files = browserFiles();
  const refused = (bytes, reason) => {
    assert.throws(() => openFile(bytes, "/projects/refused"), (error) => reason.test(String(error)), String(reason));
    assert.deepEqual(browserFiles(), files);
  };
  refused(packed.slice(0, packed.length / 2), /^The file is damaged, or it is not a \.zip file\.$/);
  refused(new Uint8Array(40_000), /^The file is damaged, or it is not a \.zip file\.$/);
  for (const name of ["prepare-settings.json", "prepare-exclusions.json"]) {
    refused(await byHand(home, (entry) => (entry.name.endsWith(name) ? { ...entry, content: "{" } : entry)), /./);
  }
  // A large file is read only where the project is.
  const large = await byHand(home, (entry) => (entry.name.endsWith(REMOVED) ? { ...entry, content: new Uint8Array(20_000_000) } : entry));
  assert.ok(openFile(large, "/projects/large").read < 3_000_000, "only the parts that are needed are read");

  console.log(JSON.stringify({
    ok: true, texts: Object.keys(inBrowser.texts).length, tokens: inBrowser.overview.totalTokens,
    types: inBrowser.overview.uniqueTypes, steps, bytes: carried.length,
  }));
} finally {
  computer.stop();
  await rm(base, { recursive: true, force: true });
}
