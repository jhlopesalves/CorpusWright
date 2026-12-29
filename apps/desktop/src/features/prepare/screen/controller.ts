import { setDisabled } from "../../../app/availability";
import { state } from "../../../app/state";
import { inBrowser } from "../../../app/surface";
import type { CleaningConfig } from "../../../generated/CleaningConfig";
import type { CleaningRuleEffect } from "../../../generated/CleaningRuleEffect";
import type { PreparationRule } from "../../../generated/PreparationRule";
import type { ProjectSource } from "../../../generated/ProjectSource";
import type { RepeatedArtifactScanProgress } from "../../../generated/RepeatedArtifactScanProgress";
import { analysisBuildState, analysisStatus, handleBuildAnalysisCorpus } from "../../analyse/workbench/build";
import { saveProjectCleaningConfig } from "../cleaning/project-settings";
import { syncDecisionsWithActiveRules } from "../cleaning/finder-decisions";
import { extractProjectPdfSources, loadCorpusFromProjectSources, openDirectoryFromPicker, openFilesFromPicker, openSourcePdfHandlingDialog } from "../corpus/controller";
import { listen } from "../ipc";
import { extractionActive, pendingExtractionPaths, cancelExtraction } from "../corpus/extraction";
import { requestSources, sourcesBusy } from "../corpus/request";
import { clearProjectSourceSelection, loadProjectSourcesForActiveProject,
  rememberSelectedProjectSource, removeSelectedProjectSources, restorableCount, restoreProjectSources } from "../sources";
import { cancelScan, Inspection, inventory } from "./inspection";
import { candidate, Passages, type Material } from "./passages";
import { coverage, type Item } from "./ranges";
import { originalLines, Reader } from "./reader";
import { cleaning, convertMarkup, loadSettings, rules, saveSettings, type InlineMarkup } from "./rules";
import { FilesScreen } from "./files";
import { Speakers } from "./speakers";
import { Texts } from "./texts";
import { draw, number, plural } from "./view";

export function initPreparation() {
  const root = document.querySelector<HTMLElement>("#preparation")!;
  const list = root.querySelector<HTMLElement>("#file-list")!;
  const reader = new Reader(root.querySelector(".prep-reader")!);
  const tools = root.querySelector<HTMLElement>(".prep-tabs .prep-tools")!;
  const alert = root.querySelector<HTMLElement>('[role="alert"]')!;
  const alertPanel = alert.parentElement!;
  const again = alertPanel.querySelector<HTMLButtonElement>('[data-action="read"]')!;
  const dismiss = alertPanel.querySelector<HTMLButtonElement>('[data-action="dismiss"]')!;
  const build = root.querySelector<HTMLButtonElement>('[data-action="build"]')!;
  const stop = root.querySelector<HTMLButtonElement>('[data-action="stop-scan"]')!;
  const undo = root.querySelector<HTMLButtonElement>('[data-action="undo"]')!;
  let texts = new Texts([]);
  let passages = new Passages();
  let speakers = new Speakers();
  let session: Inspection;
  let tab = "texts";
  let requestedTab: string | null = null;
  const stage = root.querySelector<HTMLElement>(".prep-stage")!;
  const filePane = root.querySelector<HTMLElement>("#prep-files-pane")!;
  const strip = root.querySelector<HTMLElement>(".prep-file-strip")!;
  const files = new FilesScreen(filePane, strip, header, reload, async () => {
    const owner = session;
    if (saving) await written;
    await owner.settle();
    return owner === session && owner.current;
  });
  function selectTab(next: string) {
    if (next === "files" && inBrowser()) next = "texts";
    if (tab === "files" && next !== "files") files.close();
    tab = next;
    reader.extra = tab === "speakers" ? path => speakers.field(path, answered) : null;
    speakers.forget(); answered = false;
    if (tab === "speakers") reader.processed = false;
    if (next === "files" && state.activeProject)
      void files.open(state.activeProject.rootPath).catch(fail);
  }
  let draft = "";
  let selection = "";
  let revision = 0;
  let scanId = 0;
  let countId = 0;
  let queryId = 0;
  let loadId = 0;
  let actionId = 0;
  let progress = "";
  let scanBusy = false;
  /** Changes of the settings that are not over, with their counts. */
  let applying = 0;
  /** Those that are not written yet. A decision about the texts waits only for these, and not for the counts. */
  let saving = 0;
  let written: Promise<void> = Promise.resolve();
  /** The exclusions of the project have not been read since the texts, or their extraction, changed. */
  let unread = false;
  /** Why they could not be read, until they are. */
  let notRead = "";
  let extractionId = 0;
  /** In the browser the counts are apart, and the analysis does not wait for them either. */
  const countsApart = inBrowser();
  let updating = false;
  let expanded = false;
  let shift = false;
  /** While a control of the lists is pressed nothing moves under the pointer, or the click would miss it. */
  let pressed = false;
  /** What changed during the press is drawn after it. */
  let postponed = false;
  /** Occurrences in the original texts: only another extraction changes them. */
  let occurrences: Map<string, number> | null = null;
  let markup: InlineMarkup[] = [];
  const effects = new Map<PreparationRule, CleaningRuleEffect>();
  const pending = new Set<string>();
  const extracting = new Set<string>();
  const readActions = new Set(["tab", "text", "close", "dismiss", "read", "stop-scan", "processed", "original", "expand",
    "prev", "forward", "fold", "next", "kind", "more", "go", "clear", "save", "cancel",
    "speaker-open", "speaker-more", "speaker-go"]);
  const readFields = new Set(["speaker", "written", "filter", "candidates", "tick", "pack", "all", "find", "query", "group", "position", "order"]);
  /** What is decided about the lines of a text, and what about the repeated passages alone. */
  const passageDecisions = new Set(["exclude", "retain", "bulk", "go", "line"]);
  const textDecisions = new Set([...passageDecisions, "restore", "speakers", "speaker-undo", "speaker-write", "speaker-one", "speaker-group"]);

  /** What asks for something about the files of the project: one request is answered at a time. */
  const sourceActions = new Set(["files", "folder", "extract", "handling", "ocr", "aside", "restore", "accept"]);

  /** Whether the project is not in a state that a decision could change. */
  const closed = () => extractionActive() || Boolean(session && !session.current);

  /** Disable the controls whose decision could not be kept now, and enable them again afterwards. */
  function restrict(part: HTMLElement = root) {
    part.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>("button[data-action], input[data-field], select[data-field]").forEach(control => {
      if (control === build) return;
      const action = control.dataset.action?.split(":")[0] ?? "";
      const field = control.dataset.field?.split(":")[0] ?? "";
      const locked = closed() && !readActions.has(action) && !readFields.has(field)
        || unread && textDecisions.has(action || field) || passages.stale && passageDecisions.has(action || field)
        || sourcesBusy() && (sourceActions.has(action) || field === "move");
      if (locked && !control.disabled) { setDisabled(control, true); control.dataset.locked = ""; }
      else if (!locked && control.dataset.locked !== undefined) { setDisabled(control, false); delete control.dataset.locked; }
    });
  }
  reader.painted = restrict;

  function syncExtraction() {
    extracting.clear();
    for (const path of pendingExtractionPaths()) extracting.add(path);
  }
  const positions = new Map<string, number>();

  /** What failed last. That the texts could not be read stays beside it until they are read. */
  let failure = "";
  let failures = 0;
  function showFailures() {
    alert.textContent = [notRead, failure].filter(Boolean).join(" ");
    alertPanel.hidden = !notRead && !failure;
    if (!notRead && document.activeElement === again) root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    again.hidden = !notRead;
    dismiss.hidden = !failure;
  }

  function fail(error: unknown) {
    failure = String(error);
    failures++;
    showFailures();
  }

  function clearError() {
    failure = "";
    showFailures();
  }

  function run(task: () => Promise<unknown>) {
    const id = ++actionId;
    const owner = session;
    const earlier = failures;
    const current = () => id === actionId && owner === session && owner?.current;
    // Work that the action started may have failed by itself, and that stays on the screen.
    void task().then(() => { if (current() && failures === earlier) clearError(); },
      error => { if (current()) fail(error); });
  }

  function header() {
    if (tab === "files") restrict(filePane);
    if (!session?.current) return;
    const status = analysisStatus();
    const totals = [...texts.summaries.values()];
    const after = totals.reduce((n, item) => n + item.after, 0);
    const labels = totals.reduce((n, item) => n + item.speakers, 0);
    const excluded = totals.reduce((n, item) => n + item.before - item.after - item.speakers, 0);
    const groups = texts.groups.size;
    const projected = session.projected;
    const retained = passages.items.filter(item => candidate(item) && !coverage(item, passages.paths, projected).all).length;
    const ocr = texts.sources.filter(source => source.status === "needs_ocr").length;
    const removed = restorableCount();
    root.querySelector("h1")!.textContent = session.project.name;
    root.querySelector(".prep-top p")!.textContent = plural(session.paths.length, "text")
      + (groups ? " in " + plural(groups, "subcorpus", "subcorpora") : "")
      + ", " + plural(after, "token") + ". " + (excluded > 0 ? number(excluded) + " excluded." : "No exclusions.");
    root.querySelector(".prep-top small span")!.textContent = [
      (updating || session.hasPending) && "Updating…", progress,
      retained && plural(retained, "candidate for exclusion", "candidates for exclusion") + " retained.",
      ocr && plural(ocr, "file") + " pending OCR.",
      labels && `${plural(labels, "token")} of speaker labels ${labels === 1 ? "is" : "are"} not counted.`,
      speakers.notApplied && `Speaker labels are counted in ${plural(speakers.notApplied, "text")}, because a cleaning rule changes them.`,
      session.notApplied && `Exclusions not applied in ${plural(session.notApplied, "text")}: their extracted text has changed.`,
      status === "ready" && "Analysis up to date.", status === "stale" && "Settings changed since the last build.",
    ].filter(Boolean).join(" ");
    stop.hidden = !scanBusy || !inBrowser();
    undo.hidden = !removed;
    undo.textContent = "Restore " + plural(removed, "removed text");
    build.hidden = status === "ready";
    build.disabled = (countsApart ? saving > 0 : updating || applying > 0) || session.hasPending || !session.paths.length || extractionActive();
    build.textContent = status === "stale" ? "Rebuild analysis" : "Build analysis";
    const config = state.activeCleaningConfig;
    if (tab === "files") {
      root.querySelector(".prep-top p")!.textContent = files.status;
      root.querySelector(".prep-top small span")!.textContent = files.detail;
      build.hidden = inBrowser() && !files.extractionCount;
      build.disabled = !files.extractionCount || files.blocked || extractionActive() || sourcesBusy();
      build.textContent = "Extract " + plural(files.extractionCount, "file");
      undo.hidden = true;
    }
    const counts = [files.size || texts.sources.length, texts.sources.length, passages.items.filter(item => item.kind !== "sentence_fragment").length,
      rules.filter(([key]) => config[key]).length + config.remove_patterns.length + config.removal_rules.length, speakers.count];
    root.querySelectorAll<HTMLElement>('.prep-tabs [role="tab"]').forEach((button, index) => {
      button.hidden = inBrowser() && button.dataset.action === "tab:files";
      const active = button.dataset.action === "tab:" + tab;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      if (active && tab !== "files") list.setAttribute("aria-labelledby", button.id);
      button.querySelector("small")!.textContent = counts[index] ? number(counts[index]) : "";
    });
  }

  function render() {
    if (pressed) { postponed = true; return; }
    speakers.arrange(texts);
    if (!session?.current) return;
    root.dataset.prepareTab = tab;
    stage.hidden = tab === "files";
    filePane.hidden = strip.hidden = tab !== "files";
    header();
    if (tab === "files") { draw(tools, ""); restrict(); return; }
    draw(tools, tab === "texts" ? texts.tools() : tab === "repeated" ? passages.tools(texts.groups)
      : tab === "speakers" ? speakers.tools()
      : '<button class="prep-plain" data-action="load">Load settings</button><button class="prep-plain" data-action="save">Save settings</button>');
    const group = passages.group && texts.groups.get(passages.group === "." ? "" : passages.group);
    const html = tab === "texts" ? texts.render(passages, reader.path, extracting)
      : tab === "repeated" ? passages.render(session.projected, group ? new Set(group.paths) : undefined)
      : tab === "speakers" ? speakers.render(texts, reader.path)
      : cleaning(state.activeCleaningConfig, texts.sources, session.paths.length, effects, occurrences ?? new Map(), markup, draft, expanded);
    draw(list, html);
    restrict();
  }

  async function countRules() {
    const id = ++countId;
    const owner = session;
    if (!owner?.current || tab !== "cleaning" || state.activeView !== "prepare") return;
    await owner.settle();
    const observation = owner.observation;
    const current = () => id === countId && owner === session && owner.current
      && observation === owner.observation;
    const patterns = state.activeCleaningConfig.remove_patterns;
    if (!occurrences || patterns.some(value => !occurrences!.has(value))) {
      void owner.literalCounts().then(result => {
        if (!current()) return;
        occurrences = new Map([...patterns.map((value, i): [string, number] => [value, result.custom[i]])]);
        markup = result.markup;
        render();
      }).catch(error => { if (current()) fail(error); });
    }
    for (const [key] of rules) {
      if (!current()) return;
      if (effects.has(key)) continue;
      let effect;
      try { effect = await owner.effect(key); }
      catch (error) { if (current()) throw error; else return; }
      if (!current()) return;
      effects.set(key, effect);
      render();
    }
  }

  async function refresh(paths = session.paths, resetEffects = true) {
    const id = ++revision;
    const owner = session;
    for (const path of paths) pending.add(path);
    updating = true;
    if (resetEffects) effects.clear();
    render();
    await owner.settle();
    const observation = owner.observation;
    const current = () => id === revision && owner === session && owner.current
      && observation === owner.observation;
    if (!current()) return;
    void countRules().catch(error => { if (current()) fail(error); });
    const reading = reader.path && (pending.has(reader.path) || !texts.summaries.has(reader.path))
      ? reader.open(reader.path, owner, texts, passages, undefined, extracting.has(reader.path)).then(() => null, error => ({ error }))
      : Promise.resolve(null);
    let result;
    try { result = pending.size ? await owner.summaries([...pending]) : []; }
    catch (error) {
      if (current()) { updating = false; render(); throw error; }
      return;
    }
    if (!current()) return;
    pending.clear();
    for (const summary of result) texts.summaries.set(summary.sourcePath, summary);
    updating = false;
    render();
    const source = texts.sources[texts.index.get(reader.path)!];
    if (source) reader.header(source, texts, extracting.has(source.path));
    const failure = await reading;
    if (failure && current()) throw failure.error;
    if (current()) await showLabels();
  }

  async function scan() {
    const id = ++scanId;
    const owner = session;
    scanBusy = true;
    progress = "Scanning repeated passages…";
    header();
    try {
      const report = owner.paths.length ? await owner.scan(passages.minimum) : { texts: [], passages: [], lines: [] };
      if (id !== scanId || owner !== session || !owner.current) return;
      passages.load(report);
      if (reader.path) reader.layout(session, passages);
      await filterContent();
    } catch (error) {
      if (id !== scanId || owner !== session || !owner.current) return;
      passages.interrupted();
      // The list keeps what is written in the field that has the focus, and this number is not used.
      const field = list.querySelector<HTMLInputElement>('[data-field="minimum"]');
      if (field) field.value = String(passages.minimum);
      if (scanBusy) throw error;
    } finally {
      if (id === scanId && owner === session && owner.current) { scanBusy = false; progress = ""; render(); }
    }
  }

  /** Leave the repeated passages as they were before the scan that is running. */
  async function stopScan() {
    if (!scanBusy) return;
    scanBusy = false;
    progress = "";
    header();
    await cancelScan();
  }

  let labelScan = 0;
  /** The labels of all the texts are being read. */
  let allLabels = false;
  /** Reads the speaker labels of some texts, or of all of them. */
  async function readLabels(paths?: string[]) {
    const id = ++labelScan;
    // Some texts asked for while all are read do not take the place of the others.
    if (!paths) allLabels = true;
    else if (allLabels) paths = undefined;
    const owner = session;
    await owner.settle();
    const current = () => id === labelScan && owner === session && owner.current;
    if (!current()) return;
    const asked = paths ?? owner.paths;
    let answer;
    try { answer = asked.length ? await owner.speakerLabels(asked) : []; }
    catch (error) { if (current()) throw error; return; }
    if (!current()) return;
    if (!paths) allLabels = false;
    speakers.load(answer, asked);
    render();
    await showLabels();
  }

  /** The labels of the open text, in grey when they are not counted. */
  async function showLabels() {
    const owner = session;
    const path = reader.path;
    if (!path || !speakers.loaded || !owner.paths.includes(path)) return;
    const found = await owner.labelPlaces(path);
    if (owner === session && owner.current && reader.path === path) reader.show(speakers, found);
  }

  async function decideLabels(change: ReturnType<Speakers["chooseAll"]>) {
    const owner = session;
    if (!change.length || unread || extractionActive()) { render(); return; }
    if (saving) await written;
    if (owner !== session || !owner.current) return;
    const operation = owner.changeLabels(change);
    updating = true; render();
    if (reader.path) reader.show(speakers, await owner.labelPlaces(reader.path));
    try {
      const changed = await operation;
      if (owner !== session || !owner.current) return;
      await Promise.all([refresh(changed), readLabels(changed)]);
    } catch (error) {
      if (owner === session && owner.current) { updating = owner.hasPending; void readLabels().catch(fail); }
      throw error;
    }
  }

  let writtenId = 0;
  /** Looks for a label that the person selected or wrote. */
  async function lookForWritten(value: string) {
    const owner = session;
    const path = reader.path;
    if (!path) return;
    const id = ++writtenId;
    const needed = speakers.ask(value, path);
    readerHeader();
    if (!needed) return;
    await new Promise(resolve => setTimeout(resolve, 150));
    if (id !== writtenId || owner !== session) return;
    const offers = await owner.writtenLabels(path, value);
    if (id !== writtenId || owner !== session || !owner.current || !speakers.answers(value, path)) return;
    speakers.offers = offers;
    answered = true;
    readerHeader();
  }
  let answered = false;

  function readerHeader() {
    const source = texts.sources[texts.index.get(reader.path)!];
    if (source) reader.header(source, texts, extracting.has(source.path));
  }

  async function filterContent() {
    const id = ++queryId;
    const owner = session;
    if (!passages.query.trim()) return;
    const grouped = new Map<string, Material[]>();
    for (const item of passages.items) {
      if ("line" in item || passages.bodies.has(item)) continue;
      const path = passages.paths[item.places[0].text];
      if (!grouped.has(path)) grouped.set(path, []);
      grouped.get(path)!.push(item);
    }
    for (const [path, items] of grouped) {
      const lines = originalLines(await owner.blocks(path));
      if (id !== queryId || owner !== session || !owner.current) return;
      for (const item of items) {
        const { start, end } = item.places[0];
        passages.bodies.set(item, lines.slice(start, end + 1).join(" ").replace(/\s+/g, " "));
      }
    }
    render();
  }

  async function load() {
    const id = ++loadId;
    revision++; scanId++; countId++; queryId++; actionId++;
    const project = state.activeProject;
    const same = project && session?.project === project;
    restrict();
    if (!same) {
      files.reset(); selectTab("texts"); draft = ""; expanded = false; positions.clear();
      reader.close(); passages = new Passages(); texts = new Texts([]); speakers = new Speakers();
      list.replaceChildren(); tools.replaceChildren(); markup = [];
      root.querySelector("h1")!.textContent = project?.name ?? "";
      root.querySelector(".prep-top p")!.textContent = "";
      root.querySelector(".prep-top small span")!.textContent = "";
    }
    pending.clear(); effects.clear(); syncExtraction(); occurrences = null;
    scanBusy = false; progress = ""; applying = saving = 0; unread = false; notRead = "";
    clearError();
    if (!project) return;
    const sources = await inventory(project);
    if (id !== loadId || state.activeProject !== project) return;
    session = new Inspection(project, sources);
    if (requestedTab) { selectTab(requestedTab); requestedTab = null; }
    else if (!same && !sources.length && state.activeView === "prepare") selectTab("files");
    const previous = texts;
    texts = new Texts(sources, project.rootPath);
    if (same) {
      texts.filter = previous.filter; texts.candidates = previous.candidates;
      texts.expanded = previous.expanded; texts.limits = previous.limits;
      const eligible = new Set(session.paths);
      texts.summaries = new Map([...previous.summaries].filter(([path]) => eligible.has(path)));
    }
    passages.load({ texts: [], passages: [], lines: [] });
    passages.stale = unread = true;
    const reading = ++extractionId;
    updating = true;
    render();
    if (reader.path && !texts.index.has(reader.path)) reader.close();
    if (!reader.path && window.innerWidth >= 1000) reader.path = session.paths[0] ?? sources[0]?.path ?? "";
    // Another extraction chosen in the meantime reads them itself.
    await readExclusions(session, reading);
    if (id !== loadId || !session.current) return;
    await refresh();
  }

  async function decide(items: Item[], exclude: boolean, restore = false) {
    const owner = session;
    const [paths, others] = restore ? [[reader.path], []] : [passages.paths, passages.items];
    if (unread || extractionActive()) return;
    if (saving) await written;
    if (owner !== session || !owner.current) return;
    const operation = owner.change(paths, others, new Set(items), exclude);
    updating = true; render();
    if (reader.path) reader.layout(owner, passages);
    try {
      const changed = await operation;
      if (owner === session && owner.current) await refresh(changed);
    } catch (error) {
      if (owner === session && owner.current) { updating = owner.hasPending; render(); reader.layout(owner, passages); }
      throw error;
    }
  }

  /** Read what depends on the extraction of the texts. A failure stays on the screen, with the way to repeat this. */
  async function readExclusions(owner: Inspection, id: number) {
    const config = state.activeCleaningConfig;
    const current = () => id === extractionId && owner === session && owner.current && state.activeCleaningConfig === config;
    notRead = "";
    showFailures();
    try { await owner.read(); } catch (error) {
      if (!current()) return false;
      notRead = `The texts could not be read. Exclusions and speaker labels are unavailable until they are read. ${String(error)}`;
      progress = "";
      updating = owner.hasPending;
      showFailures();
      render();
      return false;
    }
    if (!current()) return false;
    unread = false;
    void scan().catch(fail);
    void readLabels().catch(error => {
      if (!current()) return;
      notRead = `The speaker labels could not be read. ${String(error)}`;
      showFailures();
    });
    return true;
  }

  async function readAgain(owner: Inspection, id: number) {
    progress = "Extracting text"; header();
    return readExclusions(owner, id);
  }

  /** The way out of a reading that failed. */
  async function repeatReading() {
    const owner = session;
    if (!notRead || !owner?.current) return;
    if (await readAgain(owner, ++extractionId)) await refresh();
  }

  async function apply(config: CleaningConfig, extraction = false) {
    const owner = session;
    let previous = state.activeCleaningConfig;
    applying++;
    saving++;
    const earlier = written;
    let finish = () => {};
    written = Promise.all([earlier, new Promise<void>(resolve => { finish = resolve; })]).then(() => undefined);
    let held = true;
    const release = () => {
      if (held && owner === session && owner.current) { saving--; header(); }
      held = false;
      finish();
    };
    try {
      if (extraction) { extractionId++; scanId++; unread = passages.stale = true; restrict(); }
      const id = extractionId;
      // This change also finishes one of the extraction that it overtakes.
      extraction = unread;
      if (extraction) {
        notRead = "";
        showFailures();
        // The decisions made until now are about the extraction that is still on the screen.
        await earlier;
        await owner.settle();
        if (state.activeCleaningConfig !== previous) {
          const before = previous;
          previous = state.activeCleaningConfig;
          config = { ...previous, ...Object.fromEntries(Object.entries(config).filter(([key, value]) => before[key as keyof CleaningConfig] !== value)) };
        }
      }
      if (!owner.current) return;
      state.activeCleaningConfig = config;
      if (extraction) occurrences = null;
      render();
      try { await saveProjectCleaningConfig(config); } catch (error) {
        if (owner.current && state.activeCleaningConfig === config) {
          state.activeCleaningConfig = previous; render();
          if (extraction) await readAgain(owner, id);
        }
        throw error;
      }
      if (!owner.current || state.activeCleaningConfig !== config) return;
      await syncDecisionsWithActiveRules();
      if (!owner.current || state.activeCleaningConfig !== config) return;
      if (extraction) {
        if (!await readAgain(owner, id)) return;
      } else if (speakers.hasChosen) void readLabels().catch(fail);
      release();
      await refresh(owner.paths, extraction);
    } finally {
      release();
      if (owner === session && owner.current) { applying--; header(); }
    }
  }

  async function reload() {
    clearProjectSourceSelection();
    await loadProjectSourcesForActiveProject(0);
    await loadCorpusFromProjectSources();
  }

  async function extract(sources: ProjectSource[], ocr = false) {
    const owner = session;
    const paths = sources.filter(source => source.kind === "pdf").map(source => source.path);
    if (!paths.length || extractionActive()) return;
    // The extraction uses the settings, and not the counts. These go on until the extracted text is loaded.
    if (saving) await written;
    await owner.settle();
    if (owner !== session || !owner.current) return;
    await extractProjectPdfSources(paths, ocr ? "force_ocr" : null,
      "Balanced");
  }

  async function action(value: string, control?: HTMLElement) {
    const [key, arg] = value.split(":");
    if (extractionActive() && !readActions.has(key)) return;
    const i = Number(arg);
    if (key === "dismiss") { clearError(); return; }
    if (key === "read") return repeatReading();
    if (!session?.current) return;
    const config = state.activeCleaningConfig;
    const item = passages.items[i];
    const group = [...texts.groups.keys()][i] ?? "";
    const field = arg as PreparationRule;
    const source = texts.sources[texts.index.get(reader.path)!];
    switch (key) {
      case "tab":
        positions.set(tab, list.scrollTop); selectTab(arg); render(); list.scrollTop = positions.get(tab) ?? 0;
        readerHeader();
        if (tab === "speakers" && reader.path) reader.layout(session, passages);
        return countRules();
      case "build":
        if (build.disabled) return;
        if (tab === "files") return files.extract();
        document.querySelector<HTMLButtonElement>('[data-view="corpus"]')!.click();
        // There the build that is running has its own way to be cancelled.
        if (inBrowser() && analysisBuildState().building) return;
        return handleBuildAnalysisCorpus();
      case "load": {
        const project = session;
        const next = await loadSettings();
        if (next && project.current) await apply(next, true);
        return;
      }
      case "save": return saveSettings(config);
      case "add": texts.add = !texts.add; break;
      case "folder": texts.add = false; render(); return openDirectoryFromPicker();
      case "files": texts.add = false; render(); return openFilesFromPicker();
      case "clear": clearProjectSourceSelection(); texts.last = ""; break;
      case "remove": if (await removeSelectedProjectSources()) await reload(); return;
      case "undo": if (await restoreProjectSources()) await reload(); return;
      case "handling": case "extract": return openSourcePdfHandlingDialog(() => session.settle());
      case "ocr": return requestSources(() => extract([source], source.status === "needs_ocr"));
      case "cancel": return cancelExtraction();
      case "scan": passages.missing = false; render(); return scan();
      case "stop-scan": return stopScan();
      case "fold": if (texts.expanded.has(group)) texts.expanded.delete(group); else texts.expanded.add(group); break;
      case "next": texts.limits.set(group, (texts.limits.get(group) ?? 100) + 100); break;
      case "text": {
        speakers.forget(); answered = false;
        const opening = reader.open(texts.sources[i].path, session, texts, passages, undefined, extracting.has(texts.sources[i].path));
        render(); await opening; return showLabels();
      }
      case "close": reader.close(); break;
      case "processed": case "original":
        reader.processed = key === "processed";
        reader.header(source, texts, extracting.has(source.path)); reader.layout(session, passages); return;
      case "expand": reader.expand(i); reader.layout(session, passages); return;
      case "prev": case "forward": reader.step(key === "prev" ? -1 : 1); return;
      case "speakers": return decideLabels(speakers.chooseAll());
      case "speaker-open": speakers.toggle("open", arg); break;
      case "speaker-more": speakers.toggle("more", arg); break;
      case "speaker-undo": return decideLabels(speakers.removeWritten(arg));
      case "speaker-go": {
        const path = speakers.go(arg, reader.path);
        render();
        if (!path) { await showLabels(); return; }
        if (path !== reader.path) {
          speakers.forget(); answered = false;
          await reader.open(path, session, texts, passages);
        }
        await showLabels();
        reader.goToLabel();
        return;
      }
      case "speaker-write": {
        const [index, scope] = arg.split(".");
        const change = speakers.accept(speakers.offers[Number(index)], reader.path, scope === "all");
        speakers.forget(); answered = false; window.getSelection()?.removeAllRanges();
        readerHeader();
        return decideLabels(change);
      }
      case "kind": passages.open.set(arg, control?.getAttribute("aria-expanded") !== "true"); break;
      case "more": passages.limits.set(arg, (passages.limits.get(arg) ?? 12) + 50); break;
      case "bulk": {
        const items = passages.visible.get(arg) ?? [];
        if (passages.stale || !items.length) return;
        const projected = session.projected;
        return decide(items, items.some(entry => !coverage(entry, passages.paths, projected).all));
      }
      case "exclude": case "retain": case "go": {
        if (!item || passages.stale) return;
        passages.focus = i;
        // Stay in the open text when the material occurs there.
        const place = item.places.find(entry => passages.paths[entry.text] === reader.path) ?? item.places[0];
        // Queue the write before opening the text: the reader waits for the saved digest.
        const decision = key !== "go" ? decide([item], key === "exclude") : Promise.resolve();
        if (key === "go" || list.contains(control ?? null)) {
          reader.processed = false;
          await Promise.all([decision, reader.open(passages.paths[place.text], session, texts, passages, place.start)]);
        } else await decision;
        break;
      }
      case "restore": {
        const range = session.saved.get(reader.path)?.[i];
        if (range) return decide([{ places: [{ ...range, text: 0 }] }], false, true);
        return;
      }
      case "example": {
        const path = effects.get(field)?.example;
        await apply({ ...config, [field]: true });
        if (path && session.current) { reader.processed = false; await reader.open(path, session, texts, passages); render(); }
        return;
      }
      case "option": {
        const [name, value] = arg.split("=");
        if (String(config[name as keyof CleaningConfig]) === value) return;
        return apply({ ...config, [name]: name === "extract_html" ? value === "true" : value }, true);
      }
      case "disable": return apply({ ...config, [field]: false });
      case "drop": return apply({ ...config, remove_patterns: config.remove_patterns.filter((_, n) => n !== i) });
      case "forget": return apply({ ...config, removal_rules: config.removal_rules.filter((_, n) => n !== i) });
      case "pick": case "literal": {
        const literal = key === "pick" ? selection : draft;
        if (!literal || config.remove_patterns.includes(literal)) return;
        draft = ""; window.getSelection()?.removeAllRanges();
        return apply({ ...config, remove_patterns: [...config.remove_patterns, literal] });
      }
    }
    render();
  }

  async function input(control: HTMLInputElement) {
    const [key, arg] = control.dataset.field!.split(":");
    if (extractionActive() && !readFields.has(key)) return;
    const value = control.value;
    const i = Number(arg);
    switch (key) {
      case "filter": texts.filter = value; break;
      case "candidates": texts.candidates = control.checked; break;
      case "tick": case "pack": case "all": texts.choose(control.dataset.field!, control.checked, shift, passages); break;
      case "find": reader.query = value; reader.layout(session, passages); return;
      case "literal": draft = value; return;
      case "speaker": speakers.query = value; break;
      case "written": answered = false; return lookForWritten(value);
      case "speaker-one": case "speaker-group": return decideLabels(speakers.choose(key, arg, control.checked));
      case "line": return action((control.checked ? "exclude:" : "retain:") + i, control);
      case "query": passages.query = value; render(); return filterContent();
      case "group": case "position": case "order": passages[key] = value; break;
      case "minimum":
        if (!control.validity.valid || !value) return;
        passages.minimum = Number(value);
        return scan();
      case "markup": return apply(convertMarkup(state.activeCleaningConfig, markup, control.checked));
      case "rule": return apply({ ...state.activeCleaningConfig, [arg]: control.checked }, !rules.some(([rule]) => rule === arg));
    }
    render();
  }

  // The input event of a box follows its click and does not say which keys were held.
  // From the keyboard the click comes when Space goes up, perhaps after Shift.
  let held = false;
  list.addEventListener("keydown", event => { if (event.key === " ") held = event.shiftKey; }, true);
  root.addEventListener("click", event => { shift = event.shiftKey || (held && !event.detail); held = false; }, true);
  // A click with Shift would also select the words between the two places.
  list.onmousedown = event => {
    const box = (event.target as Element).closest<HTMLInputElement>('input[type="checkbox"]');
    if (box && event.shiftKey) { event.preventDefault(); box.focus(); }
  };
  root.addEventListener("pointerdown", event => {
    pressed = event.button === 0 && [list, tools].some(part => part.contains(event.target as Node));
  }, true);
  const released = (event: Event) => {
    // A press takes the focus from another control, which is not the end of it. That of the window is.
    if (!pressed || event.type === "blur" && event.target !== window) return;
    // The click comes first.
    setTimeout(() => {
      pressed = false;
      if (postponed) { postponed = false; render(); }
    });
  };
  for (const end of ["pointerup", "pointercancel", "blur"]) window.addEventListener(end, released, true);
  root.onclick = event => {
    pressed = false;
    const control = (event.target as Element).closest<HTMLElement>("[data-action]");
    if (control) run(() => action(control.dataset.action!, control));
  };
  root.oninput = event => {
    const control = event.target as HTMLInputElement;
    if (control.dataset.field) run(() => input(control));
  };
  root.onsubmit = event => { event.preventDefault(); run(() => action("literal")); };
  list.addEventListener("toggle", event => {
    if (event.target instanceof HTMLDetailsElement) expanded = event.target.open;
  }, true);
  root.onkeydown = event => {
    const target = event.target as HTMLElement;
    if (target.getAttribute("role") === "tab") {
      const tabs = [...target.parentElement!.querySelectorAll<HTMLButtonElement>('[role="tab"]')].filter(button => !button.hidden);
      const index = tabs.indexOf(target as HTMLButtonElement);
      const next = event.key === "ArrowRight" ? (index + 1) % tabs.length
        : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
        : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
      if (next >= 0) { event.preventDefault(); tabs[next].click(); tabs[next].focus(); return; }
    }
    if (event.key === "Escape" && reader.path) {
      const path = reader.path;
      void action("close").then(() => root.querySelector<HTMLElement>(`[data-action="text:${texts.index.get(path)}"]`)?.focus());
    }
    if (event.key === "Enter" && (event.target as HTMLElement).dataset.field === "find") reader.step(event.shiftKey ? -1 : 1);
  };
  const pick = root.querySelector<HTMLButtonElement>('[data-action="pick"]')!;
  pick.addEventListener("pointerdown", event => event.preventDefault());
  /** In Speakers a selection is a label: it always goes back to the beginning of its line. */
  const selectLabel = () => {
    const range = document.getSelection();
    const line = range?.anchorNode?.parentElement?.closest("[data-line]");
    if (!line || !root.contains(line) || !range?.focusNode || !line.contains(range.focusNode) || range.isCollapsed) return;
    const whole = document.createRange();
    const chosen = range.getRangeAt(0);
    whole.setStart(line, 0);
    whole.setEnd(chosen.endContainer, chosen.endOffset);
    const value = String(whole).trim();
    if (value.length > 60 || value === speakers.written) return;
    answered = false;
    run(() => lookForWritten(value));
  };
  const offer = () => {
    if (tab === "speakers") { pick.hidden = true; selectLabel(); return; }
    const range = document.getSelection();
    const line = range?.anchorNode?.parentElement?.closest("[data-line]");
    pick.hidden = !line || !root.contains(line) || !range?.focusNode || !line.contains(range.focusNode) || range.isCollapsed;
    if (pick.hidden) return;
    selection = String(range);
    const box = range!.getRangeAt(0).getBoundingClientRect();
    pick.style.setProperty("--pick-left", `${Math.max(8, Math.min(window.innerWidth - pick.offsetWidth - 8, box.left))}px`);
    pick.style.setProperty("--pick-top", `${box.bottom + 8}px`);
  };
  document.addEventListener("selectionchange", offer);
  root.querySelector(".prep-reader")!.addEventListener("scroll", () => { if (!pick.hidden) offer(); }, true);
  window.addEventListener("corpuswright:files-open", () => {
    requestedTab = "files";
    files.close();
    if (session?.current) { selectTab("files"); requestedTab = null; render(); }
  });
  window.addEventListener("corpuswright:texts-open", () => {
    requestedTab = "texts";
    if (session?.current) { selectTab("texts"); requestedTab = null; render(); }
  });
  window.addEventListener("corpuswright:sources-busy", () => { header(); restrict(); });
  window.addEventListener("corpuswright:prepare-loading", () => { build.disabled = true; restrict(); });
  window.addEventListener("corpuswright:prepare-loaded", () => void load().catch(fail));
  window.addEventListener("corpuswright:prepare-open", event => {
    const source = (event as CustomEvent<ProjectSource>).detail;
    clearProjectSourceSelection(); rememberSelectedProjectSource(source);
    selectTab("texts"); texts.filter = ""; texts.candidates = false;
    for (const [key, group] of texts.groups) if (group.paths.includes(source.path)) {
      texts.expanded.add(key); texts.limits.set(key, Math.max(100, group.paths.indexOf(source.path) + 1));
    }
    reader.processed = true;
    void reader.open(source.path, session, texts, passages).catch(fail);
    render();
    root.querySelector<HTMLElement>('[data-action="processed"]')?.focus();
  });
  new MutationObserver(() => {
    if (state.activeView !== "prepare") { countId++; files.close(); }
    else if (session?.current) {
      if (tab === "files") void files.open(session.project.rootPath).catch(fail);
      header(); void countRules().catch(fail);
    }
  }).observe(root.parentElement!, { attributes: true, attributeFilter: ["aria-hidden"] });
  void listen<RepeatedArtifactScanProgress>("repeated-passage-scan-progress", ({ payload }) => {
    if (session?.current && scanBusy) {
      progress = `Scanning repeated passages: ${payload.files_completed} of ${payload.files_total}`;
      header();
    }
  });
  window.addEventListener("corpuswright:extraction-changed", () => {
    syncExtraction();
    if (!session?.current) return;
    const source = texts.sources[texts.index.get(reader.path)!];
    if (source) reader.header(source, texts, extracting.has(source.path));
    render();
  });
}
