/** The text beside a line, with the occurrence in the middle and the others marked. */
import { GenerationCounter } from "../../../app/generation";
import type { ConcordanceExpansionResult, ConcordanceRow } from "../ipc";
import { fileName, textAttribution, textTitle, type TextAttribution } from "../corpus/format";
import { button, html, svg } from "../corpus/markup";

import { labelNodes, withoutLabelMarks } from "../../../shared/speaker-labels";
import { markOccurrences, nodeParts, tidy } from "./line-text";

/** The lines among which the reader moves. */
export interface Reading {
  row: ConcordanceRow;
  source?: {title: string; project: string; subcorpus: string; credit?: TextAttribution};
  hasPrevious: boolean;
  hasNext: boolean;
  move(step: 1 | -1): void;
}

export interface ReaderAnswers {
  question: { caseSensitive: boolean };
  read(row: ConcordanceRow): Promise<ConcordanceExpansionResult>;
}

export interface ReaderHost {
  /** The name of the project, written after the title of the text. */
  project(): string;
  subcorpus(documentId: number): string;
  search(word: string): void;
  /** The reader closes the text. */
  close(): void;
}

const ICONS = { previous: "M4 11l5-5 5 5", next: "M4 7l5 5 5-5", close: "M4 4l10 10M14 4L4 14" };
const PARAGRAPH = /\n\s*\n/;

const icon = (shape: keyof typeof ICONS, label: string, press: () => void): HTMLButtonElement =>
  button("reader-icon", svg("svg", { viewBox: "0 0 18 18", "aria-hidden": "true" }, svg("path", { d: ICONS[shape] })), press,
    { "aria-label": label, title: label });

/** A button that leads nowhere stays in place, so that the focus is not lost. */
function allow(control: HTMLButtonElement, possible: boolean): void {
  control.setAttribute("aria-disabled", String(!possible));
  control.classList.toggle("is-idle", !possible);
}

export class Reader {
  readonly element: HTMLElement;
  readonly #host: ReaderHost;
  readonly #requests = new GenerationCounter<"search-reader">();
  readonly #title = html("h2", { class: "corpus-text" });
  readonly #about = html("p");
  readonly #article = html("article", { class: "corpus-text", tabindex: 0, "aria-label": "Extended context" });
  readonly #previous: HTMLButtonElement;
  readonly #next: HTMLButtonElement;
  readonly #copy: HTMLButtonElement;
  #reading: Reading | null = null;

  constructor(host: ReaderHost) {
    this.#host = host;
    this.#previous = icon("previous", "Previous line", () => this.#move(-1));
    this.#next = icon("next", "Next line", () => this.#move(1));
    this.#copy = button("corpus-link", "Copy line and source", () => void this.#copyLine());
    this.element = html("aside", { class: "search-reader", "aria-label": "Text", hidden: true },
      html("header", {}, this.#title, this.#about,
        html("div", { class: "reader-icons" }, this.#previous, this.#next, icon("close", "Close the text", () => host.close()))),
      this.#article,
      html("footer", {}, this.#copy));
    this.#article.addEventListener("dblclick", () => {
      const word = String(getSelection()).match(/[\p{L}\p{M}\p{N}]+(?:[’'-][\p{L}\p{M}\p{N}]+)*/u)?.[0];
      if (word) host.search(word);
    });
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  async open(reading: Reading, answers: ReaderAnswers): Promise<void> {
    const request = this.#requests.next();
    const { row } = reading;
    this.#reading = reading;
    this.element.hidden = false;
    this.#title.textContent = reading.source?.title ?? textTitle(row.sourcePath, fileName(row.displayName));
    const credit = reading.source ? reading.source.credit : textAttribution(row.sourcePath);
    this.#about.textContent = reading.source
      ? [reading.source.project, reading.source.subcorpus].filter(Boolean).join(", ")
      : this.#host.subcorpus(row.documentIndex);
    if (credit) {
      this.#about.append(document.createElement("br"), document.createTextNode(credit.credit));
      if (credit.link.startsWith("https://") || credit.link.startsWith("http://")) {
        const link = html("a", { href: credit.link, target: "_blank", rel: "noopener noreferrer" }, "Source");
        this.#about.append(" ", link);
      }
    }
    this.#copy.textContent = "Copy line and source";
    allow(this.#previous, reading.hasPrevious);
    allow(this.#next, reading.hasNext);
    this.#article.setAttribute("aria-busy", "true");
    try {
      const text = await answers.read(row);
      if (this.#requests.isCurrent(request)) this.#write(text, answers.question.caseSensitive);
    } catch (error) {
      if (this.#requests.isCurrent(request)) this.#article.replaceChildren(html("p", { class: "corpus-error", role: "alert" }, `${error}`));
    } finally {
      if (this.#requests.isCurrent(request)) this.#article.removeAttribute("aria-busy");
    }
  }

  close(): void {
    this.#requests.next();
    this.#reading = null;
    this.element.hidden = true;
    this.#article.replaceChildren();
  }

  #move(step: 1 | -1): void {
    const reading = this.#reading;
    if (reading && (step === 1 ? reading.hasNext : reading.hasPrevious)) reading.move(step);
  }

  #write(answer: ConcordanceExpansionResult, caseSensitive: boolean): void {
    const before = this.#side(answer.leftText ?? `${answer.leftContext.join(" ")} `, answer.leftContext, answer.nodeTokens, caseSensitive);
    const after = this.#side(answer.rightText ?? ` ${answer.rightContext.join(" ")}`, answer.rightContext, answer.nodeTokens, caseSensitive);
    const here = html("mark", { class: "is-here" }, ...nodeParts({ node: answer.node, nodeText: answer.nodeText }));
    const middle = html("p", {}, ...before.at(-1)!, here, ...after[0]);
    const written = (paragraphs: Node[][]): HTMLElement[] =>
      paragraphs.filter((parts) => parts.length > 0).map((parts) => html("p", {}, ...parts));
    this.#article.replaceChildren(...written(before.slice(0, -1)), middle, ...written(after.slice(1)));
    this.centre();
  }

  /** Bring the occurrence into view, a little above the middle. */
  centre(): void {
    const here = this.#article.querySelector<HTMLElement>(".is-here");
    if (here) this.#article.scrollTop = here.offsetTop - this.#article.offsetTop - this.#article.clientHeight * 0.38;
  }

  /** The paragraphs of one side of the occurrence, with the other occurrences marked. */
  #side(text: string, tokens: readonly string[], query: readonly string[], caseSensitive: boolean): Node[][] {
    const paragraphs: Node[][] = [[]];
    for (const part of markOccurrences(text, tokens, query, caseSensitive)) {
      if (part.marked) {
        paragraphs.at(-1)!.push(html("mark", {}, ...labelNodes(tidy(part.text))));
        continue;
      }
      part.text.split(PARAGRAPH).forEach((piece, index) => {
        if (index > 0) paragraphs.push([]);
        if (piece !== "") paragraphs.at(-1)!.push(...labelNodes(tidy(piece)).map((node) => typeof node === "string" ? document.createTextNode(node) : node));
      });
    }
    return paragraphs;
  }

  async #copyLine(): Promise<void> {
    const reading = this.#reading;
    if (!reading) return;
    const { row } = reading;
    const line = withoutLabelMarks(tidy(`${row.leftText ?? `${row.leftContext.join(" ")} `}${row.nodeText ?? row.node}${
      row.rightText ?? ` ${row.rightContext.join(" ")}`}`)).trim();
    try {
      const title=reading.source?.title ?? textTitle(row.sourcePath, fileName(row.displayName));
      const project=reading.source?.project ?? this.#host.project();
      const credit=reading.source ? reading.source.credit : textAttribution(row.sourcePath);
      await navigator.clipboard.writeText(`${line}\n${title}, ${project}${credit?.credit ? "\n"+credit.credit : ""}`);
      if (this.#reading === reading) this.#copy.textContent = "Copied";
    } catch {
      if (this.#reading === reading) this.#copy.textContent = "Clipboard unavailable";
    }
  }
}
