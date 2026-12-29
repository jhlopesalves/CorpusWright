import type { FileBatchSource } from "../../../generated/FileBatchSource";
import type { FileExtractionSummary } from "../../../generated/FileExtractionSummary";
import type { PdfKind } from "../../../generated/PdfKind";
import type { RecognisedSource } from "../../../generated/RecognisedSource";
import { announceDecision } from "../../../app/decisions";
import { inBrowser } from "../../../app/surface";
import { requestSources, sourcesBusy } from "../corpus/request";
import { state } from "../../../app/state";
import { effectiveCleaningConfig } from "../cleaning/effective-config";
import { invoke, listen } from "../ipc";
import { startExtraction } from "../corpus/extraction";
import { batches, currentProfile, evidence, glyph, isExtracted, kinds, labels, stateLabels, type Batch, type BatchKind, type Method } from "./file-kinds";
import { methodCard } from "./file-trial";
import { draw, escape, number, plural } from "./view";

const spelling = "OCR may replace an old or unusual spelling with a modern one.";
const compactRowHeight = 48;
const pageRowHeight = 112;
interface RecognitionProgress { request_id: string; files: number; total_files: number }

export class FilesScreen {
  private root = "";
  private serial = 0;
  private records = new Map<string, FileBatchSource>();
  private kind: BatchKind | null = null;
  private methods = new Map<BatchKind, Method>();
  private recognitionId = "";
  private recognitionWork: Promise<unknown> = Promise.resolve();
  private recognising = "";
  private count = 0;
  private busy = false;
  private running = false;
  private scroll = 0;
  private rowViewport: HTMLElement | null = null;
  private rowObserver = new ResizeObserver(() => this.renderRows());
  private result = "";
  private error = "";
  private listeners: Promise<unknown>;
  private openGeneration = 0;
  private active = false;
  constructor(private pane: HTMLElement, private strip: HTMLElement, private header: () => void,
    private refreshCorpus: () => Promise<void>, private settle = async () => true) {
    for (const node of [pane, strip]) {
      node.addEventListener("click", event => {
        const control = (event.target as Element).closest<HTMLButtonElement>("button[data-action]");
        if (!control) return;
        event.stopPropagation();
        void this.action(control.dataset.action!).catch(e => this.fail(e));
      });
      node.addEventListener("input", event => {
        const control = event.target as HTMLSelectElement;
        if (!control.dataset.field?.startsWith("move:") || !control.value) return;
        event.stopPropagation();
        void this.move(control.dataset.field.slice(5), control.value as PdfKind).catch(e => this.fail(e));
      });
    }
    pane.addEventListener("scroll", event => {
      const viewport = event.target as HTMLElement;
      if (viewport.classList?.contains("files-list")) {
        this.scroll = viewport.scrollTop;
        this.renderRows();
      }
    }, true);
    pane.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      const control = (event.target as Element).closest('button[role="radio"], button[role="tab"]');
      if (!control) return;
      const siblings = [...control.parentElement!.querySelectorAll<HTMLButtonElement>(`button[role="${control.getAttribute("role")}"]`)];
      const i = siblings.indexOf(control as HTMLButtonElement);
      const next = siblings[(i + (["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : siblings.length - 1)) % siblings.length];
      if (next) { event.preventDefault(); event.stopPropagation(); next.click(); next.focus(); }
    });
    this.listeners = Promise.all([
      listen<RecognitionProgress>("file-recognition-progress", ({ payload }) => {
        if (payload.request_id !== this.recognitionId) return;
        this.recognising = `Identifying files: ${number(payload.files)} of ${number(payload.total_files)}.`;
        this.header();
      }),
      listen<{request_id: string; source: RecognisedSource}>("file-recognition-completed", ({ payload }) => {
        if (payload.request_id !== this.recognitionId) return;
        this.record(payload.source);
        this.render();
      }),
    ]);
  }
  get size() { return this.records.size; }
  get extractionCount() { return this.count; }
  get extracting() { return this.running; }
  get blocked() { return this.busy || this.running || Boolean(this.recognising); }
  get status() {
    const all = batches(this.records.values());
    const ready = all.filter(b => b.state === "ready" || b.state === "accepted").reduce((n, b) => n + b.files.filter(f => !f.source.file_intake?.set_aside).length, 0);
    const open = all.filter(b => b.state === "check").length;
    return !this.size ? "No files." : `${number(ready)} of ${plural(this.size, "file")} ready. ${open ? plural(open, "batch", "batches") + " to check." : this.recognising ? "" : "Every batch is checked."}`;
  }
  get detail() { return [this.recognising, this.result].filter(Boolean).join(" "); }
  private fail(e: unknown) { this.error = String(e); this.render(); }
  private record(record: RecognisedSource) {
    const f = this.records.get(record.source_id);
    if (f) this.records.set(record.source_id, { source: f.source, recognition: record.recognition });
  }
  private batch() { return batches(this.records.values()).find(b => b.kind === this.kind); }
  private request() { return String(++this.serial); }
  private method(b: Batch): Method {
    const selected = this.methods.get(b.kind);
    if (selected) return selected;
    return kinds[b.kind].methods.find(m => m === b.profile) ?? kinds[b.kind].methods[0] ?? "standard";
  }
  async open(root: string) {
    if (this.active && this.root === root) return;
    if (this.root !== root) {
      this.close(); this.records.clear(); this.kind = null; this.methods.clear();
      this.result = ""; this.error = ""; this.count = 0;
    }
    this.root = root; this.active = true;
    const generation = ++this.openGeneration;
    await this.listeners;
    await this.recognitionWork;
    if (!this.active || generation !== this.openGeneration) return;
    await this.reload();
    if (!this.active || generation !== this.openGeneration || inBrowser()) return;
    const requestId = this.recognitionId = this.request();
    this.recognising = "Identifying files…";
    this.render();
    this.recognitionWork = invoke<RecognisedSource[]>("recognise_project_files_command", { rootPath: root, requestId })
      .then(records => {
        if (this.recognitionId !== requestId) return;
        records.forEach(r => this.record(r));
      }).catch(error => { if (this.recognitionId === requestId) this.fail(error); })
      .then(async () => {
        if (this.recognitionId !== requestId) return;
        this.recognitionId = ""; this.recognising = "";
        await this.reload();
      }).catch(e => { if (this.active && generation === this.openGeneration) this.fail(e); });
  }
  reset() {
    this.close();
    this.root = ""; this.records.clear(); this.kind = null; this.methods.clear();
    this.count = 0; this.result = ""; this.error = "";
  }
  close() {
    this.active = false; this.openGeneration++;
    this.rowObserver.disconnect(); this.rowViewport = null;
    if (this.recognitionId) void invoke("cancel_file_recognition_command").catch(() => {});
    this.recognitionId = ""; this.recognising = "";
  }
  async reload() {
    const rootPath = this.root;
    const records = await invoke<FileBatchSource[]>("get_project_files_command", { rootPath });
    const count = await invoke<number>("project_file_extraction_count_command", { rootPath });
    if (rootPath !== this.root) return;
    this.records = new Map(records.map(f => [f.source.id, f])); this.count = count;
    this.render();
  }
  private select(kind: BatchKind) {
    if (this.kind !== kind) {
      this.kind = kind; this.scroll = 0;
    }
    this.render();
  }
  private next() {
    const all = batches(this.records.values());
    const i = all.findIndex(b => b.kind === this.kind);
    const next = [...all.slice(i + 1), ...all.slice(0, i)].find(b => b.state === "check");
    if (next) this.select(next.kind);
    else this.render();
  }
  private async move(id: string, kind: PdfKind) {
    if (inBrowser() || this.busy || this.running || sourcesBusy()) return;
    this.busy = true; this.render();
    const rootPath = this.root;
    try {
      await requestSources(async () => {
        if (!await this.settle() || rootPath !== this.root) return;
        await invoke("move_recognised_source_command", { rootPath, sourceId: id, movedTo: kind });
        if (rootPath !== this.root) return;
        await this.reload();
      });
    } finally { this.busy = false; this.render(); }
  }
  private async action(action: string) {
    const [key, arg] = action.split(":");
    if (key === "batch") {
      this.select(arg as BatchKind);
      if (this.pane.clientWidth < 850) this.pane.querySelector(".files-detail")?.scrollIntoView?.({block: "start"});
      return;
    }
    const b = this.batch();
    if (!b) return;
    if (key === "view") return;
    if (key === "method") { this.methods.set(b.kind, arg as Method); this.render(); return; }
    if (this.busy || this.running || this.recognising || sourcesBusy()) return;
    if (key === "next") { this.next(); return; }
    this.busy = true;
    this.render();
    try {
      if (key === "aside" || key === "restore") {
        const rootPath = this.root;
        const project = state.activeProject;
        const ids = b.files.map(f => f.source.id);
        const args = () => ({ rootPath, ids, aside: key === "aside", cleaningConfig: effectiveCleaningConfig() });
        await requestSources(async () => {
          const stored = this.settle().then(async current => {
            if (!current || this.root !== rootPath || state.activeProject !== project) return;
            await invoke("set_project_files_aside_command", args());
          });
          announceDecision({ rootPath, command: "set_project_files_aside_command", args, stored });
          await stored;
          if (this.root !== rootPath || state.activeProject !== project) return;
          await this.refreshCorpus(); await this.reload();
          if (key === "aside") this.next();
        });
      } else if (key === "accept") {
        const method = this.method(b);
        const live = b.files.filter(f => !f.source.file_intake?.set_aside);
        const rootPath = this.root;
        await requestSources(async () => {
          if (!await this.settle() || rootPath !== this.root) return;
          await invoke("accept_project_file_batch_command", { rootPath, ids: live.map(f => f.source.id), profile: method });
          if (rootPath !== this.root) return;
          await this.reload(); this.next();
        });
      }
    } finally { this.busy = false; this.render(); }
  }
  async extract() {
    const project = state.activeProject;
    if (!project || this.running || !this.count || this.busy || this.recognising || sourcesBusy()) return;
    if (!await this.settle() || state.activeProject !== project || sourcesBusy()) return;
    this.running = true; this.result = ""; this.error = ""; this.render();
    const paths = [...this.records.values()].filter(f => !f.source.file_intake?.set_aside).map(f => f.source.path);
    try {
      await startExtraction(project, paths, effectiveCleaningConfig(), null, "Balanced", async () => {
        await this.refreshCorpus(); await this.reload();
      }, { total: this.count, run: async () => invoke<FileExtractionSummary>("extract_project_file_batches_command", {
        rootPath: project.rootPath, cleaningConfig: effectiveCleaningConfig(),
      }), event: "file-batch-progress" });
    } catch (e) { this.fail(e); }
    finally { this.running = false; if (state.activeProject === project) await this.reload(); }
  }
  private renderRows() {
    const b = this.batch(), container = this.pane.querySelector<HTMLElement>(".files-list");
    const target = container?.querySelector<HTMLElement>(".files-list-rows");
    if (container !== this.rowViewport) {
      this.rowObserver.disconnect();
      this.rowViewport = container ?? null;
      if (container && this.active) this.rowObserver.observe(container);
    }
    if (!this.active || !b || !container || !target) return;
    const compact = b.kind === "plain";
    const rowHeight = compact ? compactRowHeight : pageRowHeight;
    container.style.setProperty("--files-row-height", `${rowHeight}px`);
    const viewportHeight = container.clientHeight || 640;
    this.scroll = Math.min(Math.max(0, this.scroll), Math.max(0, b.files.length * rowHeight - viewportHeight));
    const start = Math.max(0, Math.floor(this.scroll / rowHeight) - 4);
    const end = Math.min(b.files.length, Math.ceil((this.scroll + viewportHeight) / rowHeight) + 4);
    draw(target, b.files.slice(start, end).map(f => {
      const move = !inBrowser() && f.recognition && b.kind !== "unreadable";
      const options = (Object.keys(kinds) as BatchKind[]).filter(kind => kind !== b.kind && kind !== "plain" && kind !== "unreadable");
      const status = [isExtracted(f) && "Extracted", f.recognition?.moved_to && "Moved", f.source.file_intake?.set_aside && "Set aside"].filter(Boolean).join(", ");
      return `<li data-row="${escape(f.source.id)}"><span><b title="${escape(f.source.file_name)}">${escape(f.source.file_name)}</b>
        ${status ? `<small>${status}</small>` : ""}</span>
        <span>${escape(evidence(f))}</span>${compact ? "" : `<span>${f.recognition?.measured.pages.length ? plural(f.recognition.measured.pages.length, "page") : ""}</span>`}
        ${move ? `<select data-field="move:${escape(f.source.id)}" aria-label="Move ${escape(f.source.file_name)} to" ${this.busy || this.running || this.recognising ? "disabled" : ""}><option value="">Move to</option>${options.map(kind => `<option value="${kind}">${kinds[kind].name}</option>`).join("")}</select>` : ""}</li>`;
    }).join(""));
    container.querySelector<HTMLElement>(".files-before")!.style.setProperty("--files-spacer", `${start * rowHeight}px`);
    container.querySelector<HTMLElement>(".files-after")!.style.setProperty("--files-spacer", `${(b.files.length - end) * rowHeight}px`);
  }
  render() {
    if (!this.active) return;
    const all = batches(this.records.values());
    if (!all.some(b => b.kind === this.kind)) {
      this.kind = all[0]?.kind ?? null;
      this.scroll = 0;
    }
    const b = this.batch();
    draw(this.strip, all.map(batch => `<button type="button" data-action="batch:${batch.kind}" data-weight="${batch.files.length}" data-state="${batch.state}" aria-current="${batch.kind === this.kind}" aria-label="${kinds[batch.kind].name}, ${plural(batch.files.length, "file")}, ${stateLabels[batch.state]}"><i></i><small>${batch.files.length < 20 ? "" : kinds[batch.kind].short}</small></button>`).join(""));
    this.strip.querySelectorAll<HTMLElement>("[data-weight]").forEach(el => el.style.setProperty("--files-weight", el.dataset.weight!));
    if (!b) { draw(this.pane, `<p class="prep-empty" role="status">${this.recognising || "No files."}</p>`); this.header(); return; }
    const def = kinds[b.kind], methods = def.methods, method = this.method(b);
    const recommend = b.kind === "digital1" || b.kind === "digital2" || b.kind === "damaged";
    const blocked = this.busy || this.running || Boolean(this.recognising);
    const different = b.files.filter(f => isExtracted(f) && currentProfile(f) !== method).length;
    const needsAccept = b.state === "check" && methods.length || b.state !== "aside" && methods.length && this.methods.has(b.kind) && b.profile !== method;
    draw(this.pane, `<div class="files-layout"><nav class="files-batches" aria-label="File batches">${all.map(batch => `<button class="files-batch" data-action="batch:${batch.kind}" aria-current="${batch.kind === b.kind}">${glyph(batch.kind)}<span><b>${kinds[batch.kind].name}</b><small>${plural(batch.files.length, "file")}${batch.pages ? ", " + plural(batch.pages, "page") : ""}</small></span><em data-state="${batch.state}">${stateLabels[batch.state]}</em></button>`).join("")}</nav>
      <section class="files-detail"><h2>${def.name}</h2><p class="files-about">${def.description}</p>
      ${this.error ? `<p role="alert">${escape(this.error)}</p>` : ""}
      <div class="files-turn"><div role="tablist" aria-label="Extraction"><button role="tab" data-action="view:files" aria-selected="true" tabindex="0">Files <small>${number(b.files.length)}</small></button></div></div>
      ${methods.length && b.state !== "aside" ? `<div role="radiogroup" aria-label="Method">${methods.map(m => methodCard(m, method === m, recommend && m === def.methods[0])).join("")}</div>` : ""}
      <div class="files-list" data-compact="${b.kind === "plain"}" tabindex="0" aria-label="Files in the batch"><div class="files-before"></div><ul class="files-list-rows"></ul><div class="files-after"></div></div>
      ${method !== "standard" && methods.length ? `<p class="files-about">${spelling}</p>` : ""}
      ${different && needsAccept ? `<p class="files-about">${plural(different, "text")} will be extracted again. Their exclusions may no longer apply.</p>` : ""}
      <footer class="files-footer"><p>Applies to ${plural(b.files.length, "file")}${b.pages ? ", " + plural(b.pages, "page") : ""}.</p>
      ${b.kind !== "unreadable" ? `<button class="prep-plain" data-action="${b.state === "aside" ? "restore" : "aside"}" ${blocked ? "disabled" : ""}>${b.state === "aside" ? "Restore batch" : "Set batch aside"}</button>` : ""}
      ${!inBrowser() && b.kind !== "unreadable" && b.state !== "aside" ? `<button class="primary-btn" data-action="${needsAccept ? "accept" : "next"}" ${blocked ? "disabled" : ""}>${needsAccept ? "Accept: " + labels[method] : "Next batch"}</button>` : ""}</footer></section></div>`);
    this.renderRows();
    const container = this.pane.querySelector<HTMLElement>(".files-list");
    if (container && container.scrollTop !== this.scroll) container.scrollTop = this.scroll;
    this.header();
  }
}
