/** The list of built-in corpora: one row each, with its details below when the row is opened. */
import { type Corpus, mb, number, resourceUrl } from "./catalogue";
import {
  type Filters, type Order, NO_FILTERS, PERIODS, PLAIN_LIST_LIMIT,
  choose, languageName, languagesOf, mediumText, sort, tokensText,
} from "./listing";

interface Actions {
  open(id: string): void;
  /** Whether the texts of a corpus are already kept in this browser. */
  kept(corpus: Corpus): Promise<boolean>;
}

const COLUMNS: ReadonlyArray<{ name: string; order?: Order }> = [
  { name: "Corpus", order: "name" }, { name: "Contents" }, { name: "Medium" },
  { name: "Period", order: "period" }, { name: "Tokens", order: "tokens" },
];
const MEDIA = ["Spoken", "Written", "Prepared speech"];

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function button(className: string, text: string, act: () => void): HTMLButtonElement {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", act);
  return node;
}

function link(text: string, address: string | null): Node | string {
  if (!address) return text;
  const url = new URL(address, location.href);
  if (url.protocol !== "https:" && url.protocol !== "http:") return text;
  const node = element("a", "", text);
  node.href = url.href;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}

function chevron(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 10 10");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M3 1l4 4-4 4");
  svg.append(path);
  return svg;
}

function subcorpora(corpus: Corpus): HTMLTableElement {
  const { analysis } = corpus;
  const heading = (text: string) => {
    const cell = element("th", "", text);
    cell.scope = "col";
    return cell;
  };
  const row = (name: string, texts: number, tokens: number) =>
    element("tr", "", element("td", "", name), element("td", "", number(texts)), element("td", "", number(tokens)));
  return element("table", "",
    element("thead", "", element("tr", "", heading("Subcorpus"), heading("Texts"), heading("Tokens"))),
    element("tbody", "", ...analysis.subcorpora.map(group => row(group.name, group.texts, group.tokens))),
    element("tfoot", "", row("Whole corpus", analysis.texts, analysis.tokens)));
}

function citation(corpus: Corpus): HTMLElement {
  const copy = button("corpus-link", "Copy citation", () =>
    void navigator.clipboard.writeText(corpus.citation).then(() => { copy.textContent = "Copied"; }, () => {}));
  return element("dd", "", corpus.citation, " ", copy);
}

function notices({ id, analysis }: Corpus): HTMLElement {
  const links = [
    link("Licence notice", resourceUrl(analysis.notice).href),
    link("Credits of the texts", resourceUrl(analysis.credits).href),
    link("Annotation licence notice", resourceUrl(analysis.annotation.notice).href),
    ...(id === "oanc" ? [link("OANC agreement", resourceUrl("oanc/AGREEMENT.txt").href)] : []),
  ];
  return element("dd", "", ...links.flatMap((item, index) => (index ? [", ", item] : [item])));
}

export class CorpusList {
  readonly #root: HTMLElement;
  readonly #actions: Actions;
  readonly #opened = new Set<string>();
  readonly #results = element("div", "corpus-results");
  readonly #count = element("output", "corpus-count");
  #corpora: Corpus[] = [];
  #filters: Filters = { ...NO_FILTERS };
  #order: Order = "name";

  constructor(root: HTMLElement, actions: Actions) {
    this.#root = root;
    this.#actions = actions;
  }

  show(corpora: Corpus[]): void {
    this.#corpora = corpora;
    this.#root.replaceChildren(...(this.#filtered ? [this.#controls()] : []), this.#results);
    this.#draw();
  }

  /** Puts the focus back on the button that opened a corpus. */
  focus(id: string): void {
    this.#root.querySelector<HTMLElement>(`button[data-corpus="${CSS.escape(id)}"]`)?.focus();
  }

  get #filtered(): boolean {
    return this.#corpora.length > PLAIN_LIST_LIMIT;
  }

  #controls(): HTMLElement {
    const text = element("input");
    text.type = "search";
    text.placeholder = "Name, contents or source";
    text.setAttribute("aria-label", "Filter by name, contents or source");
    text.addEventListener("input", () => this.#filter({ text: text.value }));
    const menu = (name: "medium" | "period", label: string, options: string[], value: (option: string) => string) => {
      const choice = (option: string, chosen: string) => {
        const node = element("option", "", option);
        node.value = chosen;
        return node;
      };
      const select = element("select", "", choice("any", ""), ...options.map(option => choice(option, value(option))));
      select.addEventListener("change", () => this.#filter({ [name]: select.value }));
      return element("label", "", `${label} `, select);
    };
    this.#count.setAttribute("role", "status");
    const form = element("form", "corpus-filters", element("div", "",
      text,
      menu("medium", "Medium", MEDIA, option => option.toLowerCase()),
      menu("period", "Period", PERIODS.map(period => period.name), option => option),
      this.#count));
    form.addEventListener("submit", event => event.preventDefault());
    form.addEventListener("reset", () => this.#filter({ ...NO_FILTERS }));
    return form;
  }

  #filter(change: Partial<Filters>): void {
    this.#filters = { ...this.#filters, ...change };
    this.#draw();
  }

  #draw(): void {
    if (!this.#filtered) {
      const sections = languagesOf(this.#corpora).map((language, index) => {
        const rows = this.#corpora.filter(corpus => corpus.language === language).map(corpus => this.#item(corpus));
        return element("section", index ? "corpus-group" : "corpus-group is-first",
          element("h2", "", languageName(language)),
          element("div", "", ...(index ? [] : [this.#headings()]), ...rows));
      });
      this.#results.replaceChildren(...sections);
      return;
    }
    const chosen = sort(choose(this.#corpora, this.#filters), this.#order);
    const sections = languagesOf(chosen).map(language => element("section", "",
      element("h2", "", languageName(language)),
      ...chosen.filter(corpus => corpus.language === language).map(corpus => this.#item(corpus))));
    const none = element("p", "corpus-none", "No corpus matches these filters. ",
      button("corpus-link", "Clear filters", () => this.#root.querySelector("form")?.reset()));
    this.#results.replaceChildren(element("div", "corpus-columns", this.#index(),
      element("div", "", this.#headings(), ...(chosen.length ? sections : [none]))));
    this.#count.textContent = `${chosen.length} of ${this.#corpora.length} corpora`;
  }

  /** The languages with the number of corpora that pass the other filters. */
  #index(): HTMLElement {
    const others = choose(this.#corpora, { ...this.#filters, language: "" });
    const items = ["", ...languagesOf(this.#corpora)].map(language => {
      const count = others.filter(corpus => !language || corpus.language === language).length;
      const item = button("", language ? languageName(language) : "All languages", () => {
        this.#filter({ language });
        this.#results.querySelector<HTMLElement>(`[data-language="${language}"]`)?.focus();
      });
      item.dataset.language = language;
      item.setAttribute("aria-pressed", String(this.#filters.language === language));
      item.append(element("small", "", String(count)));
      return item;
    });
    const nav = element("nav", "corpus-index", ...items);
    nav.setAttribute("aria-label", "Language");
    return nav;
  }

  #headings(): HTMLElement {
    return element("div", "corpus-row corpus-headings", ...COLUMNS.map(({ name, order }) => {
      if (!this.#filtered || !order) return element("span", "", name);
      const heading = button("", name, () => {
        this.#order = order;
        this.#draw();
        this.#results.querySelector<HTMLElement>(`[data-order="${order}"]`)?.focus();
      });
      heading.dataset.order = order;
      heading.title = `Order by ${name.toLowerCase()}`;
      heading.setAttribute("aria-pressed", String(this.#order === order));
      return element("span", "", heading);
    }));
  }

  #item(corpus: Corpus): HTMLElement {
    const { id, name, list, analysis } = corpus;
    const medium = mediumText(corpus);
    const period = list?.period.text ?? "";
    const tokens = tokensText(analysis.tokens);
    const details = element("div", "corpus-details");
    details.id = `about-${id}`;
    const title = button("corpus-name", "", () => {
      if (!this.#opened.delete(id)) this.#opened.add(id);
      show();
    });
    title.append(chevron(), element("span", "", name));
    title.setAttribute("aria-controls", details.id);
    const show = () => {
      const opened = this.#opened.has(id);
      title.setAttribute("aria-expanded", String(opened));
      details.hidden = !opened;
      if (opened && !details.hasChildNodes()) details.append(...this.#details(corpus));
    };
    show();
    const open = button("corpus-open", "Open", () => this.#actions.open(id));
    open.dataset.corpus = id;
    open.setAttribute("aria-label", `Open ${name}`);
    const row = element("div", "corpus-row",
      element("h3", "", title),
      element("p", "corpus-contents", list?.contents ?? corpus.description),
      element("p", "corpus-medium", medium),
      element("p", "corpus-period", ...period.split(", ").flatMap((part, index) => [...(index ? [", "] : []), element("span", "", part)])),
      element("p", "corpus-tokens", tokens),
      // The same three facts in one line, for narrow windows.
      element("p", "corpus-facts", [medium, period, `${tokens} tokens`].filter(Boolean).join(", ")),
      open);
    row.addEventListener("click", event => {
      if ((event.target as Element).closest("button, a") || getSelection()?.toString()) return;
      title.click();
    });
    return element("article", "corpus-item", row, details);
  }

  #details(corpus: Corpus): Node[] {
    const { source, licence } = corpus;
    const download = element("dd", "", `${mb(corpus.package.bytes)}, on first opening`);
    void this.#actions.kept(corpus).then(kept => {
      if (kept) download.textContent = `${mb(corpus.package.bytes)}, kept in this browser`;
    });
    const facts: Array<[string, HTMLElement]> = [
      ["Source", element("dd", "", link(source.name, source.address))],
      ["Licence", element("dd", "", link(licence.name, licence.address))],
      ["Changes", element("dd", "", corpus.changes)],
      ["Citation", citation(corpus)],
      ["Notices", notices(corpus)],
      ["Download", download],
    ];
    return [subcorpora(corpus), element("dl", "", ...facts.flatMap(([term, value]) => [element("dt", "", term), value]))];
  }
}
