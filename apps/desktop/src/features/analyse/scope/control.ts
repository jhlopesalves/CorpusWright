/** The button in the bar that names the texts described by Words and Search, and its menu. */
import type { TextSize } from "../corpus/answers";
import { counted, texts, whole } from "../corpus/format";
import { html } from "../corpus/markup";
import { TOP_FOLDER } from "../corpus/profile";
import type { TextChoice } from "./choice";
import { TextsDialogue } from "./dialogue";

export interface ScopeControlElements {
  anchor: HTMLElement;
  button: HTMLButtonElement;
  menu: HTMLElement;
}

export class ScopeControl {
  readonly #elements: ScopeControlElements;
  readonly #choice: TextChoice;
  readonly #texts: () => Promise<readonly TextSize[]>;
  readonly #failed: (message: string) => void;
  readonly #compare?: () => void;
  #dialogue: TextsDialogue | null = null;

  constructor(
    elements: ScopeControlElements,
    choice: TextChoice,
    allTexts: () => Promise<readonly TextSize[]>,
    failed: (message: string) => void,
    compare?: () => void,
  ) {
    this.#compare = compare;
    this.#elements = elements;
    this.#choice = choice;
    this.#texts = allTexts;
    this.#failed = failed;
    const { anchor, button, menu } = elements;
    button.addEventListener("click", () => {
      if (menu.hidden) this.#open();
      else this.close();
    });
    menu.addEventListener("click", (event) => this.#choose(event.target as Element));
    anchor.addEventListener("keydown", (event) => this.#key(event));
    document.addEventListener("click", (event) => {
      if (!anchor.contains(event.target as Node)) this.close();
    });
    choice.onChange(() => this.render());
    this.render();
  }

  render(): void {
    const { anchor, button, menu } = this.#elements;
    const { name } = this.#choice.scope;
    anchor.hidden = this.#choice.documentCount < 2;
    if (anchor.hidden) this.close();
    // The subcorpora can arrive when the menu is open.
    else if (!menu.hidden) this.#open();
    button.querySelector("span")!.textContent = name ?? "Whole corpus";
    button.classList.toggle("is-chosen", name !== null);
  }

  close(restoreFocus = false): void {
    const { button, menu } = this.#elements;
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (restoreFocus) button.focus();
  }

  #open(): void {
    const { button, menu } = this.#elements;
    const { scope, subcorpora, documentCount } = this.#choice;
    const own = scope.ids !== null && scope.subcorpus === null;
    menu.replaceChildren(
      item("whole", "Whole corpus", texts(documentCount), scope.ids === null),
      ...subcorpora.map(({ name, ids, tokens }, index) => item(String(index), name,
        `${texts(ids.length)}, ${counted(tokens, "token", "tokens")}`, scope.subcorpus === index)),
      html("button", { type: "button", class: "app-menu-item scope-own", "data-scope": "own", "aria-pressed": String(own) },
        `Selected texts${own ? `: ${whole(scope.ids!.size)}` : ""}`),
      this.#compare && subcorpora.length > 1
        ? html("button", { type: "button", class: "app-menu-item scope-compare", "data-scope": "compare" }, "Compare subcorpora") : "",
    );
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    // A narrow window leaves no room for the menu at the right of its button.
    menu.style.setProperty("--scope-shift", "0px");
    const beyond = menu.getBoundingClientRect().right - (document.documentElement.clientWidth - 12);
    if (beyond > 0) menu.style.setProperty("--scope-shift", `${-Math.round(beyond)}px`);
    (menu.querySelector<HTMLElement>("[aria-pressed='true']") ?? menu.querySelector<HTMLElement>("button"))?.focus();
  }

  #choose(target: Element): void {
    const chosen = target.closest<HTMLElement>("[data-scope]")?.dataset.scope;
    if (chosen === undefined) return;
    this.close(true);
    if (chosen === "whole") this.#choice.chooseWhole();
    else if (chosen === "compare") this.#compare?.();
    else if (chosen === "own") void this.#openDialogue();
    else this.#choice.chooseSubcorpus(Number(chosen));
  }

  async #openDialogue(): Promise<void> {
    const { subcorpora } = this.#choice;
    try {
      const all = await this.#texts();
      this.#dialogue ??= new TextsDialogue((ids) => this.#choice.chooseTexts(ids));
      this.#dialogue.open({
        texts: all,
        groups: subcorpora.length > 0 ? subcorpora : [{ name: TOP_FOLDER, ids: all.map(({ id }) => id) }],
        chosen: this.#choice.scope.ids,
      });
    } catch (error) {
      this.#failed(`${error}`);
    }
  }

  #key(event: KeyboardEvent): void {
    const { menu } = this.#elements;
    if (menu.hidden) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      this.close(true);
      return;
    }
    const items = [...menu.querySelectorAll<HTMLElement>("button")];
    const last = items.length - 1;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const target = { ArrowDown: Math.min(last, at + 1), ArrowUp: Math.max(0, at - 1), Home: 0, End: last }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    items[target].focus();
  }
}

const item = (value: string, name: string, size: string, chosen: boolean): HTMLElement =>
  html("button", { type: "button", class: "app-menu-item scope-item", "data-scope": value, "aria-pressed": String(chosen) },
    html("b", {}, name), html("small", {}, size));
