/** The corpus from end to end, by subcorpus, with a mark where the query occurs. */
import type { ConcordanceProfile } from "../ipc";
import { text } from "../corpus/axes";
import type { Drawing, DrawSize } from "../corpus/figures";
import { counted, roundPercent, texts, whole } from "../corpus/format";
import { button, html, svg } from "../corpus/markup";
import { figureFile, saveFigure } from "../corpus/save-figure";
import type { Scope, Subcorpus } from "../scope/choice";

const HEIGHT = 34;
const GAP = 6;
/** From so many occurrences on, the marks show how many an interval has and not each of them. */
const CROWDED = 4000;
/** The marks have so many strengths, each drawn as one shape. */
const STRENGTHS = 20;

interface StripDrawing extends Drawing {
  places: Array<{ x: number; width: number }>;
}

/** Whether the choice of texts has any of a subcorpus. */
export const isInside = (scope: Scope, { ids }: Subcorpus): boolean =>
  scope.ids === null || ids.some((id) => scope.ids!.has(id));

/** How strong the mark of an interval is, from 0 to 1. */
function strength(count: number, most: number, total: number): number {
  if (total > CROWDED) return 0.12 + 0.88 * count / most;
  return 1 - (1 - (total > 600 ? 0.5 : 0.85)) ** count;
}

export function drawStrip(
  profile: ConcordanceProfile,
  parts: readonly Subcorpus[],
  scope: Scope,
  { width, scale }: DrawSize,
  named = false,
): StripDrawing {
  const height = HEIGHT * scale;
  const sizes = parts.length > 0 ? parts.map(({ tokens }) => tokens) : [1];
  const all = sizes.reduce((sum, tokens) => sum + tokens, 0) || 1;
  const room = width - GAP * (sizes.length - 1);
  const most = Math.max(1, ...profile.groups.flatMap(({ intervals }) => intervals));
  const strengths = Array.from({ length: STRENGTHS }, () => "");
  const marks: SVGElement[] = [];
  let left = 0;
  const places = sizes.map((tokens, index) => {
    const place = { x: left, width: tokens / all * room };
    left += place.width + GAP;
    const inside = parts.length === 0 || isInside(scope, parts[index]);
    marks.push(svg("rect", {
      class: inside ? "search-ground" : "search-ground is-outside", x: place.x, y: 0, width: place.width, height,
    }));
    const { intervals } = profile.groups[index];
    const step = place.width / intervals.length;
    intervals.forEach((count, interval) => {
      if (count === 0) return;
      const level = Math.min(STRENGTHS - 1, Math.floor(strength(count, most, profile.totalHits) * STRENGTHS));
      const wide = Math.max(1, step);
      const x = place.x + Math.min(place.width - wide, interval * step);
      strengths[level] += `M${x.toFixed(2)} 0h${wide.toFixed(2)}v${height}h${(-wide).toFixed(2)}z`;
    });
    return place;
  });
  strengths.forEach((path, level) => {
    if (path !== "") marks.push(svg("path", { class: "search-mark", d: path, "fill-opacity": (level + 1) / STRENGTHS }));
  });
  if (named) {
    let written = -Infinity;
    parts.forEach((part, index) => {
      const { x } = places[index];
      if (x < written) return;
      const label = `${part.name} ${whole(profile.groups[index].occurrences)}`;
      written = x + label.length * 7 * scale;
      marks.push(text(x, height + 18 * scale, label));
    });
  }
  return { width, height: height + (named && parts.length > 0 ? 22 * scale : 0), marks, points: [], places };
}

/** Where most of the occurrences are, for the whole of a corpus with subcorpora. */
export function mostOccurrences({ groups, totalHits }: ConcordanceProfile, parts: readonly Subcorpus[]): string {
  if (parts.length < 2 || totalHits === 0) return "";
  const most = groups.reduce((best, group, index) => group.occurrences > groups[best].occurrences ? index : best, 0);
  const tokens = groups.reduce((sum, { selectedTokens }) => sum + selectedTokens, 0);
  const share = roundPercent(groups[most].occurrences / totalHits);
  return `${share.replace(/^[ou]/, (letter) => letter.toUpperCase())} of the occurrences and ${
    roundPercent(groups[most].selectedTokens / tokens)} of the tokens are in ${parts[most].name}.`;
}

export interface StripHost {
  /** Choose a subcorpus, or the whole corpus when it is chosen already. */
  choose(index: number): void;
  textScale(): number;
}

export class Strip {
  readonly element: HTMLElement;
  readonly save: HTMLButtonElement;
  readonly #host: StripHost;
  readonly #svg = svg("svg", { class: "search-strip-plot", role: "img" });
  readonly #parts = html("div", { class: "search-parts" });
  #buttons: HTMLButtonElement[] = [];
  #shown: { profile: ConcordanceProfile; parts: readonly Subcorpus[]; scope: Scope } | null = null;

  constructor(host: StripHost) {
    this.#host = host;
    this.element = html("div", { class: "search-strip" }, this.#svg, this.#parts);
    this.save = button("corpus-link", "Save SVG", () => this.#save(), { "aria-label": "Save SVG: positions in the corpus" });
  }

  show(profile: ConcordanceProfile, parts: readonly Subcorpus[], scope: Scope): void {
    this.#shown = { profile, parts, scope };
    if (this.#buttons.length !== parts.length) {
      this.#buttons = parts.map((_, index) => button("search-part", "", () => this.#host.choose(index)));
      this.#parts.replaceChildren(...this.#buttons);
    }
    this.draw();
  }

  draw(): void {
    const width = this.element.clientWidth;
    if (!this.#shown || width === 0) return;
    const { profile, parts, scope } = this.#shown;
    const scale = this.#host.textScale();
    const { height, marks, places } = drawStrip(profile, parts, scope, { width, scale });
    this.#svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.#svg.setAttribute("height", String(height));
    this.#svg.setAttribute("aria-label", `Positions of “${profile.query}” in corpus order`);
    this.#svg.replaceChildren(...marks);
    this.#buttons.forEach((each, index) => {
      const { name } = parts[index];
      const { occurrences, documentsWithHits, selectedDocuments } = profile.groups[index];
      const inside = isInside(scope, parts[index]);
      const place = places[index];
      const said = inside
        ? `${name}: ${counted(occurrences, "occurrence", "occurrences")} in ${whole(documentsWithHits)} of ${texts(selectedDocuments)}`
        : name;
      each.style.setProperty("--x", `${place.x}px`);
      each.style.setProperty("--width", `${place.width}px`);
      each.setAttribute("aria-pressed", String(scope.subcorpus === index));
      each.setAttribute("aria-label", said);
      each.title = said;
      each.textContent = place.width <= 34 * scale ? ""
        : place.width > 150 * scale && inside ? `${name} ${whole(occurrences)}` : name;
    });
  }

  #save(): void {
    const shown = this.#shown;
    if (!shown) return;
    const { profile, parts, scope } = shown;
    const size = { width: this.element.clientWidth, scale: this.#host.textScale() };
    const title = `Positions of “${profile.query}” in corpus order`;
    void saveFigure(title, () => figureFile(
      this.element, drawStrip(profile, parts, scope, size, true), {
        title,
        caption: `${counted(profile.totalHits, "occurrence", "occurrences")} in ${texts(profile.documentIds.length)}${
          scope.name === null ? "" : `, ${scope.name}`}.`,
      }, size.scale));
  }
}
