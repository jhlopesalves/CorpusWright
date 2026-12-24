/** The dialogue "Selected texts": the texts of the corpus by subcorpus, chosen one by one. */
import type { TextSize } from "../corpus/answers";
import { counted, fileName, texts, whole } from "../corpus/format";
import { button, html } from "../corpus/markup";
import { VirtualRows } from "../virtual-rows";

/** A corpus with more texts than this opens with its subcorpora closed. */
const OPEN_TEXTS = 60;

export interface TextGroup {
  name: string;
  ids: readonly number[];
}

export interface TextsToChoose {
  groups: readonly TextGroup[];
  texts: readonly TextSize[];
  chosen: ReadonlySet<number> | null;
}

/** A row of the list: the heading of a subcorpus, or a text. */
type Row = { group: number; text: null } | { group: number; text: number };

export class TextsDialogue {
  readonly #dialogue = html("dialog", { class: "texts-dialogue corpus-view", "aria-labelledby": "texts-dialogue-title" });
  readonly #apply: (ids: ReadonlySet<number>) => void;
  readonly #filter = html("input", {
    type: "search", class: "texts-filter", placeholder: "Filter by title", "aria-label": "Filter by title", autocomplete: "off", spellcheck: "false",
  });
  readonly #list = html("div", { class: "texts-list" });
  readonly #empty = html("p", { class: "corpus-lead texts-empty", role: "status", hidden: true }, "No title matches the filter.");
  readonly #size = html("p", { role: "status" });
  readonly #confirm: HTMLButtonElement;
  readonly #rows: VirtualRows;
  #groups: readonly TextGroup[] = [];
  #texts: readonly TextSize[] = [];
  #names: string[] = [];
  /** The names of the texts in lower case, to filter them. */
  #searched: string[] = [];
  #draft = new Set<number>();
  #closed = new Set<number>();
  #shown: Row[] = [];
  /** The texts of each subcorpus that the filter shows. */
  #seen: number[][] = [];

  constructor(apply: (ids: ReadonlySet<number>) => void) {
    this.#apply = apply;
    this.#confirm = button("corpus-do", "Apply", () => this.#finish());
    const form = html("form", {},
      html("h2", { id: "texts-dialogue-title" }, "Selected texts"),
      html("p", { class: "corpus-lead" }, "The selection applies to Words and Search."),
      html("div", { class: "texts-tools" },
        this.#filter,
        button("corpus-link", "Select all", () => this.#set(this.#seen.flat(), true)),
        button("corpus-link", "Clear selection", () => this.#set(this.#seen.flat(), false))),
      html("div", { class: "texts-stage" }, this.#list, this.#empty),
      html("footer", {}, this.#size,
        button("corpus-link", "Cancel", () => this.#dialogue.close()), this.#confirm));
    form.addEventListener("submit", (event) => event.preventDefault());
    this.#dialogue.append(form);
    this.#rows = new VirtualRows(this.#list, { draw: (index) => this.#draw(index) });
    this.#filter.addEventListener("input", () => this.#refilter());
    this.#list.addEventListener("change", (event) => this.#change(event.target as HTMLInputElement));
    this.#list.addEventListener("click", (event) => this.#toggle(event.target as Element));
    this.#list.addEventListener("keydown", (event) => this.#key(event));
    new ResizeObserver(() => { if (this.#dialogue.open) this.#rows.resize(); }).observe(this.#list);
    document.body.append(this.#dialogue);
  }

  get element(): HTMLDialogElement {
    return this.#dialogue;
  }

  open({ groups, texts: all, chosen }: TextsToChoose): void {
    this.#groups = groups;
    this.#texts = all;
    this.#names = all.map((text) => fileName(text.path));
    this.#searched = this.#names.map((name) => name.toLowerCase());
    this.#draft = new Set(chosen ?? all.map((text) => text.id));
    this.#closed = new Set(groups.length > 1 && all.length > OPEN_TEXTS ? groups.map((_, index) => index) : []);
    this.#filter.value = "";
    this.#dialogue.showModal();
    this.#refilter();
    this.#filter.focus();
  }

  #finish(): void {
    this.#dialogue.close();
    this.#apply(this.#draft);
  }

  #refilter(): void {
    const wanted = this.#filter.value.trim().toLowerCase();
    this.#seen = this.#groups.map((group) =>
      wanted === "" ? [...group.ids] : group.ids.filter((id) => this.#searched[id].includes(wanted)));
    this.#list.scrollTop = 0;
    this.#arrange(0);
  }

  /** List the rows again, after the filter or an open subcorpus changed. */
  #arrange(top = this.#rows.top): void {
    const filtered = this.#filter.value.trim() !== "";
    this.#shown = this.#seen.flatMap((ids, group): Row[] => ids.length === 0 ? [] : [
      { group, text: null },
      ...(filtered || !this.#closed.has(group) ? ids.map((text) => ({ group, text })) : []),
    ]);
    this.#empty.hidden = this.#shown.length > 0;
    const scale = Number(getComputedStyle(this.#list).getPropertyValue("--cw-font-scale")) || 1;
    this.#rows.show(this.#shown.length, Math.max(36, Math.round(38 * scale)), top);
    this.#summarise();
  }

  #draw(index: number): HTMLElement {
    const { group, text } = this.#shown[index];
    if (text !== null) {
      return html("label", { class: "texts-row corpus-check", "data-row": index },
        html("input", { type: "checkbox", "data-text": text, checked: this.#draft.has(text) }),
        html("span", { class: "corpus-text" }, this.#names[text]),
        html("small", {}, counted(this.#texts[text].tokens, "token", "tokens")));
    }
    const { name } = this.#groups[group];
    const open = this.#filter.value.trim() !== "" || !this.#closed.has(group);
    const row = html("div", { class: "texts-row texts-group corpus-check", "data-row": index },
      html("input", { type: "checkbox", "data-group": group, "aria-label": name }),
      html("button", { type: "button", "data-open": group, "aria-expanded": String(open) }, html("b", {}, name), html("small")));
    this.#mark(row, group);
    return row;
  }

  /** The three states of a subcorpus, and how many of its texts are selected. */
  #mark(row: HTMLElement, group: number): void {
    const seen = this.#seen[group];
    const selected = seen.reduce((sum, id) => sum + Number(this.#draft.has(id)), 0);
    const box = row.querySelector("input")!;
    box.checked = selected === seen.length;
    box.indeterminate = selected > 0 && selected < seen.length;
    row.querySelector("small")!.textContent = `${whole(selected)} of ${whole(seen.length)}`;
  }

  #change(box: HTMLInputElement): void {
    if (box.dataset.text !== undefined) this.#set([Number(box.dataset.text)], box.checked);
    else if (box.dataset.group !== undefined) this.#set(this.#seen[Number(box.dataset.group)], box.checked);
  }

  #set(ids: readonly number[], selected: boolean): void {
    for (const id of ids) {
      if (selected) this.#draft.add(id);
      else this.#draft.delete(id);
    }
    // The rows stay where they are, with their focus: only what they say is brought up to date.
    for (const box of this.#list.querySelectorAll<HTMLInputElement>("input[data-text]")) {
      box.checked = this.#draft.has(Number(box.dataset.text));
    }
    for (const row of this.#list.querySelectorAll<HTMLElement>(".texts-group")) {
      this.#mark(row, Number(row.querySelector("input")!.dataset.group));
    }
    this.#summarise();
  }

  #toggle(target: Element): void {
    const opener = target.closest<HTMLElement>("[data-open]");
    if (!opener) return;
    const group = Number(opener.dataset.open);
    if (!this.#closed.delete(group)) this.#closed.add(group);
    this.#arrange();
    this.#list.querySelector<HTMLElement>(`[data-open="${group}"]`)?.focus({ preventScroll: true });
  }

  /** The arrows move between the rows, those that are not in the document included. */
  #key(event: KeyboardEvent): void {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const target = event.target as HTMLElement;
    const from = target.closest<HTMLElement>("[data-row]");
    if (!step || !from) return;
    event.preventDefault();
    const index = Number(from.dataset.row) + step;
    if (index < 0 || index >= this.#shown.length) return;
    this.#rows.reveal(index);
    const row = this.#rows.row(index);
    (target instanceof HTMLButtonElement ? row?.querySelector("button") ?? row?.querySelector("input") : row?.querySelector("input"))
      ?.focus({ preventScroll: true });
  }

  #summarise(): void {
    let tokens = 0;
    for (const id of this.#draft) tokens += this.#texts[id].tokens;
    this.#size.textContent =
      `${whole(this.#draft.size)} of ${texts(this.#texts.length)}, ${counted(tokens, "token", "tokens")}`;
    this.#confirm.disabled = this.#draft.size === 0;
  }
}
