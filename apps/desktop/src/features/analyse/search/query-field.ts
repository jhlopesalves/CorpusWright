/** The query as the title of the page, with the types that begin with what is written. */
import { GenerationCounter } from "../../../app/generation";
import { whole } from "../corpus/format";
import { html } from "../corpus/markup";
import { caseButton } from "../fields";
import type { FrequencyTermItem } from "../ipc";

const TYPING_MS = 80;
const LIST = "search-suggestions";

export interface QueryFieldHost {
  search(query: string, caseSensitive: boolean): void;
  suggest(beginning: string, caseSensitive: boolean): Promise<FrequencyTermItem[]>;
}

export class QueryField {
  readonly element: HTMLElement;
  readonly #host: QueryFieldHost;
  readonly #input = html("input", {
    type: "text", class: "ask-query corpus-text", "aria-label": "Search a word or phrase",
    autocomplete: "off", spellcheck: "false", enterkeyhint: "search", role: "combobox", "aria-expanded": "false",
    "aria-controls": LIST, "aria-autocomplete": "list",
  });
  readonly #case: HTMLButtonElement;
  readonly #list = html("ul", { id: LIST, class: "search-suggestions corpus-text", role: "listbox", "aria-label": "Types", hidden: true });
  readonly #requests = new GenerationCounter<"search-suggestions">();
  #caseSensitive = false;
  #choice = -1;
  #typing = 0;

  constructor(host: QueryFieldHost) {
    this.#host = host;
    this.#case = caseButton(() => {
      this.#caseSensitive = !this.#caseSensitive;
      this.#case.setAttribute("aria-pressed", String(this.#caseSensitive));
      this.#submit();
    });
    const form = html("form", { role: "search" }, html("span", { class: "ask-field" }, this.#input, this.#case), this.#list);
    this.element = form;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const chosen = this.#items[this.#choice]?.dataset.word;
      if (chosen !== undefined) this.#input.value = chosen;
      // The keys of the lines work as soon as the query is written.
      this.#input.blur();
      this.#submit();
    });
    this.#input.addEventListener("input", () => {
      window.clearTimeout(this.#typing);
      this.#requests.next();
      this.#typing = window.setTimeout(() => void this.#suggest(), TYPING_MS);
    });
    this.#input.addEventListener("keydown", (event) => this.#key(event));
    this.#input.addEventListener("focus", () => this.#input.select());
    this.#input.addEventListener("blur", () => this.#hide());
    // The list keeps the focus in the field, so that a click on it is not lost.
    this.#list.addEventListener("pointerdown", (event) => event.preventDefault());
    this.#list.addEventListener("click", (event) => {
      const word = (event.target as Element).closest<HTMLElement>("[data-word]")?.dataset.word;
      if (word === undefined) return;
      this.#input.value = word;
      this.#submit();
    });
  }

  get query(): string {
    return this.#input.value.trim();
  }

  get caseSensitive(): boolean {
    return this.#caseSensitive;
  }

  /** Write a query without searching it. */
  set(query: string, caseSensitive: boolean): void {
    this.#hide();
    this.#input.value = query;
    this.#caseSensitive = caseSensitive;
    this.#case.setAttribute("aria-pressed", String(caseSensitive));
  }

  focus(): void {
    this.#input.focus();
    this.#input.select();
  }

  get #items(): HTMLElement[] {
    return [...this.#list.children] as HTMLElement[];
  }

  #submit(): void {
    this.#hide();
    this.#host.search(this.query, this.#caseSensitive);
  }

  #hide(): void {
    window.clearTimeout(this.#typing);
    this.#requests.next();
    this.#list.hidden = true;
    this.#choice = -1;
    this.#input.setAttribute("aria-expanded", "false");
    this.#input.removeAttribute("aria-activedescendant");
  }

  async #suggest(): Promise<void> {
    const beginning = this.query;
    if (beginning.length < 2 || /\s/.test(beginning)) {
      this.#hide();
      return;
    }
    const request = this.#requests.next();
    const words = await this.#host.suggest(beginning, this.#caseSensitive).catch(() => []);
    if (!this.#requests.isCurrent(request)) return;
    this.#hide();
    if (words.length === 0) return;
    this.#list.replaceChildren(...words.map(({ token, frequency }, index) => html("li", {
      role: "option", id: `${LIST}-${index}`, "data-word": token, "aria-selected": "false",
    }, token, html("small", {}, whole(frequency)))));
    this.#list.hidden = false;
    this.#input.setAttribute("aria-expanded", "true");
  }

  #key(event: KeyboardEvent): void {
    if (this.#list.hidden) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      this.#hide();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = this.#items;
    const step = event.key === "ArrowDown" ? 1 : -1;
    this.#choice = this.#choice < 0 ? (step === 1 ? 0 : items.length - 1) : (this.#choice + step + items.length) % items.length;
    items.forEach((item, index) => item.setAttribute("aria-selected", String(index === this.#choice)));
    this.#input.setAttribute("aria-activedescendant", `${LIST}-${this.#choice}`);
  }
}
