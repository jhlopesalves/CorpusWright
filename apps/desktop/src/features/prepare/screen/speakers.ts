/** The labels that name whoever speaks: which ones there are, and which are not counted. */
import type { CountedSpeakerLabel } from "../../../generated/CountedSpeakerLabel";
import type { SourceSpeakerLabels } from "../../../generated/SourceSpeakerLabels";
import type { SpeakerLabel } from "../../../generated/SpeakerLabel";
import type { TextSpeakerLabels } from "../../../generated/TextSpeakerLabels";
import type { WrittenSpeakerLabels } from "../../../generated/WrittenSpeakerLabels";
import { labelNames } from "../../../shared/speaker-labels";
import type { Texts } from "./texts";
import { escape, number, plural, search } from "./view";

const SHOWN_LABELS = 8;
const SHOWN_TEXTS = 20;

const keyOf = (label: SpeakerLabel) => `${label.form}:${label.name}`;
/** Labels written by the person keep their signs in the project and are named without them. */
export const nameOf = (label: SpeakerLabel) => label.name.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || label.name;

interface TextState {
  path: string;
  speakers: boolean;
  notApplied: boolean;
  labels: Map<string, CountedSpeakerLabel>;
  /** Keys of the labels that are not counted. */
  chosen: Set<string>;
}

interface Row { key: string; label: SpeakerLabel; count: number; tokens: number; texts: TextState[] }

interface Group { id: string; name: string; texts: TextState[]; rows: Row[]; speakers: boolean }

type Marked = "none" | "some" | "all";

const covered = (rows: Row[]): Marked => {
  let chosen = 0;
  let total = 0;
  for (const row of rows) for (const text of row.texts) { total++; if (text.chosen.has(row.key)) chosen++; }
  return !chosen ? "none" : chosen === total ? "all" : "some";
};

const box = (field: string, name: string, marked: Marked) =>
  `<input type="checkbox" data-field="${escape(field)}" aria-label="${escape(name)}: not counted" ${
    marked === "all" ? "checked" : marked === "some" ? 'aria-checked="mixed"' : ""}>`;

export class Speakers {
  loaded = false;
  query = "";
  written = "";
  offers: WrittenSpeakerLabels[] = [];
  /** The label whose places are shown in the open text. */
  focus = "";
  private asked = "";
  private texts = new Map<string, TextState>();
  private open = new Set<string>();
  private more = new Set<string>();
  private groups: Group[] = [];
  private arranged = false;

  /** Labels of the texts read again. A text that is not in the answer has none. */
  load(answer: TextSpeakerLabels[], paths: string[]) {
    for (const path of paths) this.texts.delete(path);
    for (const text of answer) {
      const labels = new Map(text.found.map(item => [keyOf(item.label), item]));
      for (const item of text.chosen) labels.set(keyOf(item.label), item);
      this.texts.set(text.sourcePath, {
        path: text.sourcePath, speakers: text.speakers, notApplied: text.notApplied, labels,
        chosen: new Set(text.chosen.map(item => keyOf(item.label))),
      });
    }
    this.loaded = true;
  }

  get count() {
    return this.groups.reduce((sum, group) => sum + group.rows.length, 0);
  }

  get notApplied() {
    return [...this.texts.values()].filter(text => text.notApplied).length;
  }

  get hasChosen() {
    return [...this.texts.values()].some(text => text.chosen.size > 0);
  }

  isChosen(path: string, label: SpeakerLabel) {
    return this.texts.get(path)?.chosen.has(keyOf(label)) ?? false;
  }

  /** Subcorpora when the project has them, and texts when it does not. Speakers come first. */
  arrange(texts: Texts) {
    const places: [string, string, string[]][] = texts.groups.size
      ? [...texts.groups].map(([key, group]) => [key, group.name, group.paths])
      : texts.sources.map(source => [source.path, source.file_name, [source.path]]);
    this.groups = [];
    for (const speakers of [true, false]) {
      for (const [key, name, paths] of places) {
        const states = paths.flatMap(path => this.texts.get(path) ?? [])
          .filter(text => (text.speakers || [...text.labels.values()].some(item => item.label.form === "written")) === speakers);
        if (!states.length) continue;
        const rows = new Map<string, Row>();
        for (const text of states) {
          for (const [id, item] of text.labels) {
            let row = rows.get(id);
            if (!row) rows.set(id, row = { key: id, label: item.label, count: 0, tokens: 0, texts: [] });
            row.count += item.count;
            row.tokens += item.tokens;
            row.texts.push(text);
          }
        }
        this.groups.push({ id: `${speakers ? "s" : "o"}:${key}`, name, texts: states, speakers,
          rows: [...rows.values()].sort((a, b) => b.count - a.count) });
      }
    }
    if (this.groups.length && !this.arranged) { this.open.add(this.groups[0].id); this.arranged = true; }
  }

  private get likely() { return this.groups.filter(group => group.speakers); }

  tools() { return search("speaker", "Find a speaker", this.query); }

  render(texts: Texts, current: string) {
    if (!this.loaded) return "";
    const likely = this.likely;
    const speaking = likely.reduce((sum, group) => sum + group.texts.length, 0);
    const total = texts.sources.length;
    const all = likely.length > 0 && likely.every(group => covered(group.rows) === "all");
    const byText = !texts.groups.size;
    const query = this.query.trim().toLowerCase();
    const list = (groups: Group[]) => groups.map(group => this.group(group, byText, query)).join("");
    const others = list(this.groups.filter(group => !group.speakers));
    const bare = texts.sources.filter(source => !this.texts.has(source.path));
    const shown = this.more.has("bare") || bare.length <= SHOWN_TEXTS ? bare : [];
    return `<div class="prep-found"><p>${likely.length ? `Speaker labels found in ${number(speaking)} of ${plural(total, "text")}.` : "No speaker labels found."}</p>${
      likely.length ? `<button class="prep-act" data-action="speakers">${all ? "Count the speaker labels" : "Leave out the speaker labels"}</button>` : ""}</div>
      <p class="prep-lead">Labels at the beginning of a paragraph. Those marked remain visible in the texts and in the concordance, and are left out of every count. The classification is heuristic.</p>
      ${this.groups.length ? `<div class="prep-speaker-head"><span>${byText ? "Text" : "Subcorpus"}</span><span>Tokens</span><span>Not counted</span></div>` : ""}
      ${list(likely)}${others ? `<h3 class="prep-sub-label">Other recurring labels</h3>${others}` : ""}${
      bare.length && !query ? `<h3 class="prep-sub-label">Texts without speaker labels</h3>${shown.map(source =>
        `<div class="prep-bare"><button data-action="text:${texts.index.get(source.path)}" aria-pressed="${source.path === current}"><span>${escape(source.file_name)}</span></button></div>`).join("")}${
        shown.length ? "" : `<button class="prep-link" data-action="speaker-more:bare">Show ${plural(bare.length, "text")}</button>`}` : ""}`;
  }

  private group(group: Group, byText: boolean, query: string) {
    const rows = group.rows.filter(row => nameOf(row.label).toLowerCase().includes(query));
    if (!rows.length) return "";
    const open = this.open.has(group.id) || query !== "";
    const limit = this.more.has(group.id) || query ? rows.length : SHOWN_LABELS;
    const tokens = group.rows.reduce((sum, row) => sum + row.tokens, 0);
    const labels = plural(group.rows.length, "label") + (byText ? "" : ` in ${plural(group.texts.length, "text")}`);
    const index = this.groups.indexOf(group);
    const written = group.rows.some(row => row.label.form === "written");
    return `<div class="prep-speaker-group"><div class="prep-group prep-speaker"><button data-action="speaker-open:${index}" aria-expanded="${open}"><i></i><b>${escape(group.name)}</b><small>${labels}</small></button><span>${number(tokens)}</span>${
      box(`speaker-group:${index}`, group.name, covered(group.rows))}</div>${open ? `<div class="prep-speaker-rows">${rows.slice(0, limit).map(row => {
        const at = group.rows.indexOf(row);
        const name = nameOf(row.label);
        return `<div class="prep-speaker"><button data-action="speaker-go:${index}.${at}" aria-pressed="${this.focus === row.key}"><q>${escape(name)}</q><small>${plural(row.count, "time")}</small></button><span>${number(row.tokens)}</span>${
          box(`speaker-one:${index}.${at}`, name, covered([row]))}</div>`;
      }).join("")}${rows.length > limit ? `<button class="prep-link" data-action="speaker-more:${index}">Show ${number(rows.length - limit)} more</button>` : ""}${
        written ? `<button class="prep-link" data-action="speaker-undo:${index}">Remove these labels</button>` : ""}</div>` : ""}</div>`;
  }

  toggle(action: "open" | "more", arg: string) {
    const id = arg === "bare" ? arg : this.groups[Number(arg)].id;
    const set = action === "open" ? this.open : this.more;
    if (set.has(id)) set.delete(id); else set.add(id);
  }

  private row(arg: string) {
    const [group, row] = arg.split(".").map(Number);
    return this.groups[group].rows[row];
  }

  /** The text to open for a label: the one already open, or the first that has it. */
  go(arg: string, current: string) {
    const row = this.row(arg);
    const same = this.focus === row.key;
    this.focus = same ? "" : row.key;
    return same ? "" : (row.texts.find(text => text.path === current) ?? row.texts[0]).path;
  }

  isFocused(label: SpeakerLabel) { return this.focus === keyOf(label); }

  /** Marks labels, or counts them again, and says what changes in the project. */
  choose(field: string, arg: string, leaveOut: boolean): SourceSpeakerLabels[] {
    if (field === "speaker-one") return this.change([this.row(arg)], leaveOut);
    return this.change(this.groups[Number(arg)].rows, leaveOut);
  }

  chooseAll() {
    const rows = this.likely.flatMap(group => group.rows);
    return this.change(rows, covered(rows) !== "all");
  }

  /** Labels written by the person are not proposals: without the choice they go. */
  removeWritten(arg: string) {
    const rows = this.groups[Number(arg)].rows.filter(row => row.label.form === "written");
    const changed = this.change(rows, false);
    for (const row of rows) for (const text of row.texts) text.labels.delete(row.key);
    return changed;
  }

  private change(rows: Row[], leaveOut: boolean) {
    const changed = new Set<TextState>();
    for (const row of rows) for (const text of row.texts) {
      if (text.chosen.has(row.key) === leaveOut) continue;
      if (leaveOut) text.chosen.add(row.key); else text.chosen.delete(row.key);
      changed.add(text);
    }
    return this.decisions(changed);
  }

  private decisions(texts: Iterable<TextState>): SourceSpeakerLabels[] {
    return [...texts].map(text => ({ sourcePath: text.path,
      labels: [...text.chosen].map(key => text.labels.get(key)!.label) }));
  }

  /** The decisions after leaving out a written label, in one text or in all that have it. */
  accept(offer: WrittenSpeakerLabels, path: string, everywhere: boolean): SourceSpeakerLabels[] {
    return offer.texts.filter(text => everywhere || text.sourcePath === path).map(({ sourcePath, labels }) => {
      const present = this.texts.get(sourcePath);
      const kept = present ? [...present.chosen].map(key => present.labels.get(key)!.label) : [];
      const known = new Set(kept.map(keyOf));
      return { sourcePath, labels: [...kept, ...labels.filter(label => !known.has(keyOf(label)))] };
    });
  }

  /** A written label is looked for once: typing and selecting ask many times. */
  ask(written: string, path: string) {
    this.written = written;
    const question = `${path}\n${written.trim()}`;
    if (question === this.asked) return false;
    this.asked = question;
    this.offers = [];
    return written.trim() !== "";
  }

  answers(written: string, path: string) { return this.asked === `${path}\n${written.trim()}`; }

  forget() { this.written = ""; this.asked = ""; this.offers = []; }

  /** The field above the open text, and what can be done with what is written in it. */
  field(path: string, answered: boolean) {
    const offers = this.offers.flatMap((offer, index) => {
      const names = labelNames(offer.labels.map(item => nameOf(item.label)));
      const here = offer.labels.reduce((sum, item) => sum + item.count, 0);
      const act = (scope: string, text: string) =>
        `<button class="prep-act" data-action="speaker-write:${index}.${scope}">${escape(text)}</button>`;
      return [act("here", `Leave out ${names}, ${plural(here, "time")}`),
        ...(offer.texts.some(text => text.sourcePath !== path)
          ? [act("all", `Leave out ${names} in ${plural(offer.texts.length, "text")}, ${plural(offer.count, "time")}`)] : [])];
    });
    return `<div class="prep-write"><label for="prep-written">Select a label in the text, or write it</label><input id="prep-written" data-field="written" value="${escape(this.written)}" autocomplete="off" spellcheck="false"><div role="status">${
      offers.length ? offers.join("") : answered && this.written.trim() ? "<span>No paragraph of this text begins with it.</span>" : ""}</div></div>`;
  }
}
