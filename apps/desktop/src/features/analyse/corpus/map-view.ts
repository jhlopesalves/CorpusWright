/**
 * The map of the vocabulary: every type with ten or more occurrences, by frequency and DP.
 *
 * The marks and the two lines are drawn once on a canvas. Pointing at a type moves a ring over it and leaves the
 * canvas alone, which keeps the map fluid with many thousands of types.
 */
import type { VocabularyMap } from "../ipc";
import { counted, whole } from "./format";
import { layOutMap, nearestInDirection, nearestMark, wordAt, type Direction, type MapCurve, type MapLayout } from "./map-layout";
import { button, html, svg } from "./markup";
import { PointExplorer } from "./points";
import { drawFile, measureWith, saveFigure, withFileColours } from "./save-figure";
import type { FigureHost } from "./figure-view";

const TITLE = "Types with ten or more occurrences, by frequency and DP";
const NOTE = "Types with ten or more occurrences. Horizontal axis: frequency, logarithmic scale. "
  + "Vertical axis: DP, with evenly dispersed types at the top. "
  + "Solid line: lowest DP possible at each frequency. "
  + "Dashed line: mean DP when the occurrences are placed at random among the tokens.";
const SHADES = 100;
/** Closer than this to a mark, a click is meant for the mark and not for a word written over it. */
const ON_MARK = 5;
const CURVE_WIDTH = 1.6;
/** The edge that separates a line from the types under it. */
const CURVE_EDGE = 4.4;
const CURVE_DASHES = [6, 5];

/** The colours between the ten steps of a ramp. */
function shadesOf(ramp: string[]): string[] {
  const channels = ramp.map((colour) => [1, 3, 5].map((at) => Number.parseInt(colour.slice(at, at + 2), 16)));
  return Array.from({ length: SHADES + 1 }, (_, shade) => {
    const place = shade / SHADES * (ramp.length - 1);
    const step = Math.min(ramp.length - 2, Math.floor(place));
    return `#${channels[step].map((from, channel) =>
      Math.round(from + (channels[step + 1][channel] - from) * (place - step)).toString(16).padStart(2, "0")).join("")}`;
  });
}

const rampOf = (style: CSSStyleDeclaration, name: string): string[] =>
  Array.from({ length: 10 }, (_, step) => style.getPropertyValue(`--cw-corpus-${name}-${step}`).trim());

export class MapView {
  readonly element: HTMLElement;
  readonly #host: FigureHost;
  readonly #plot = html("div", { class: "corpus-map-plot" });
  readonly #canvas: HTMLCanvasElement;
  readonly #documentCount: number;
  readonly #points: PointExplorer;
  #map: VocabularyMap | null = null;
  #layout: MapLayout | null = null;
  /** Mean DP of random placement, by frequency. */
  #random = new Map<number, number>();
  #drawnSize = "";

  constructor(documentCount: number, host: FigureHost) {
    this.#documentCount = documentCount;
    this.#host = host;
    this.#canvas = html("canvas", {
      class: "corpus-map-canvas", role: "group", tabindex: 0, "aria-label": TITLE, "aria-describedby": host.keysId,
    });
    this.#plot.append(this.#canvas);
    this.element = html("div", { class: "corpus-map", "data-figure": "map" },
      this.#plot,
      html("div", { class: "corpus-map-note" },
        html("p", {}, NOTE),
        button("corpus-link", "Save SVG", () => {
          if (this.#layout) void saveFigure(TITLE, () => this.file()!);
        }, { "aria-label": `Save SVG: ${TITLE}` })),
    );
    // A written word is a way into Search. Everywhere else a click keeps the nearest type open.
    this.#canvas.addEventListener("click", (event) => {
      const word = this.#wordUnder(event);
      if (word === null) return;
      event.stopImmediatePropagation();
      host.openWord(this.#map!.tokens[word]);
    });
    this.#canvas.addEventListener("pointermove", (event) => {
      this.#canvas.classList.toggle("is-on-word", this.#wordUnder(event) !== null);
    });
    this.#points = new PointExplorer({
      target: this.#canvas,
      plot: this.#plot,
      count: () => this.#layout?.x.length ?? 0,
      point: (index) => this.#point(index),
      nearest: (x, y) => this.#layout && (this.#wordAt(x, y) ?? nearestMark(this.#layout, x, y)),
      step: (from, key) => this.#step(from, key),
      openWord: (token) => host.openWord(token),
      announce: (text) => host.announce(text),
    });
  }

  get layout(): MapLayout | null {
    return this.#layout;
  }

  show(map: VocabularyMap): void {
    if (map.tokens.length === 0) {
      this.element.replaceChildren(html("p", { class: "corpus-map-empty" }, "No type has ten or more occurrences."));
      return;
    }
    this.#map = map;
    this.#random = new Map(map.dispersionReferences.map(({ frequency, randomDispersion }) => [frequency, randomDispersion]));
    this.draw(true);
  }

  draw(again = false): void {
    const { clientWidth: width, clientHeight: height } = this.#plot;
    const size = `${width} ${height}`;
    if (!this.#map || width === 0 || height === 0 || (!again && size === this.#drawnSize)) return;
    this.#drawnSize = size;
    const style = getComputedStyle(this.element);
    const serif = style.getPropertyValue("--cw-font-reading");
    this.#layout = layOutMap({
      map: this.#map, width, height, scale: this.#host.textScale(),
      measure: measureWith(serif), measureName: measureWith(style.getPropertyValue("--cw-font-chrome"), 600),
    });
    this.#paint(style, serif);
    this.#points.refresh();
  }

  release(): boolean {
    if (this.#points.pinned === null) return false;
    this.#points.choose(null);
    return true;
  }

  fail(message: string): void {
    this.#plot.replaceChildren(html("p", { class: "corpus-error", role: "alert" }, message));
  }

  /** The map as an SVG file, on white and in the colours of the light variant. */
  file(): string | null {
    const map = this.#map;
    const shown = this.#layout;
    if (!map || !shown) return null;
    const scale = this.#host.textScale();
    return withFileColours(this.element, (mount) => {
      const style = getComputedStyle(mount);
      const read = (name: string): string => style.getPropertyValue(name).trim();
      const [serif, sans] = [read("--cw-font-reading"), read("--cw-font-chrome")];
      const layout = layOutMap({
        map, width: shown.width, height: shown.height, scale, measure: measureWith(serif), measureName: measureWith(sans, 600),
      });
      const shades = shadesOf(rampOf(style, "dispersion"));
      const { area } = layout;
      const line = { stroke: read("--cw-corpus-line") };
      const label = { fill: read("--cw-corpus-soft"), "font-family": sans, "font-size": 12.5 * scale };
      const marks: SVGElement[] = [
        ...layout.frequencies.flatMap(({ at, label: name }) => [
          svg("line", { ...line, x1: at, x2: at, y1: area.top, y2: area.bottom }),
          svg("text", { ...label, x: Math.max(at, 32 * scale), y: layout.height - 12, "text-anchor": "middle" }, name),
        ]),
        ...layout.dispersions.flatMap(({ at, label: name }) => [
          svg("line", { ...line, x1: area.left, x2: area.right, y1: at, y2: at }),
          svg("text", { ...label, x: area.left - 9, y: at + 4, "text-anchor": "end" }, name),
        ]),
      ];
      for (let index = map.tokens.length - 1; index >= 0; index -= 1) {
        marks.push(svg("circle", {
          cx: layout.x[index], cy: layout.y[index], r: layout.radius[index],
          fill: shades[Math.round(layout.shade[index] * SHADES)], "fill-opacity": layout.opacity[index],
        }));
      }
      const halo = {
        stroke: read("--cw-corpus-surface"), "stroke-width": 4, "stroke-linejoin": "round", "paint-order": "stroke",
      };
      const soft = read("--cw-corpus-soft");
      const curve = ({ points }: MapCurve, attributes: Record<string, string | number | null>): SVGElement =>
        svg("path", {
          d: points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(""),
          fill: "none", "stroke-linejoin": "round", ...attributes,
        });
      marks.push(
        ...layout.curves.map((line) => curve(line, { stroke: halo.stroke, "stroke-width": CURVE_EDGE })),
        ...layout.curves.map((line) => curve(line, {
          stroke: soft, "stroke-width": CURVE_WIDTH, "stroke-dasharray": line.dashed ? CURVE_DASHES.join(" ") : null,
        })),
      );
      marks.push(...layout.curves.map(({ name, x, y, size }) => svg("text", {
        ...halo, fill: soft, "font-family": sans, "font-weight": 600, x, y, "font-size": size,
      }, name)));
      marks.push(...layout.words.map((word) => svg("text", {
        ...halo, fill: read("--cw-corpus-ink"), "font-family": serif, x: word.x, y: word.y, "font-size": word.size,
      }, map.tokens[word.index])));
      const file = drawFile(
        { width: layout.width, height: layout.height, marks },
        { title: TITLE, caption: NOTE.slice(NOTE.indexOf(".") + 2) }, scale, sans,
      );
      // Thousands of marks carry their own attributes. Only the words around them take theirs from the page.
      file.removeAttribute("class");
      file.querySelector("rect")?.setAttribute("fill", read("--cw-corpus-surface"));
      for (const text of file.querySelectorAll<SVGTextElement>(":scope > text")) {
        const title = text.classList.contains("corpus-file-title");
        text.setAttribute("fill", read(title ? "--cw-corpus-ink" : "--cw-corpus-soft"));
        text.setAttribute("font-family", sans);
        text.setAttribute("font-size", String((title ? 16 : 13.5) * scale));
        if (title) text.setAttribute("font-weight", "600");
      }
      file.querySelectorAll("[class]").forEach((element) => element.removeAttribute("class"));
      return new XMLSerializer().serializeToString(file);
    });
  }

  #paint(style: CSSStyleDeclaration, serif: string): void {
    const layout = this.#layout!;
    const map = this.#map!;
    const scale = this.#host.textScale();
    const density = Math.min(3, window.devicePixelRatio || 1);
    this.#canvas.width = Math.round(layout.width * density);
    this.#canvas.height = Math.round(layout.height * density);
    const context = this.#canvas.getContext("2d");
    if (!context) return;
    context.scale(density, density);
    const colour = (name: string): string => style.getPropertyValue(`--cw-corpus-${name}`).trim();
    const { area } = layout;

    context.font = `500 ${12.5 * scale}px ${style.getPropertyValue("--cw-font-chrome")}`;
    context.fillStyle = colour("map-label");
    context.strokeStyle = colour("map-grid");
    context.lineWidth = 1;
    const line = (x1: number, y1: number, x2: number, y2: number): void => {
      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
      context.stroke();
    };
    context.textAlign = "center";
    for (const { at, label } of layout.frequencies) {
      line(at, area.top, at, area.bottom);
      context.fillText(label, Math.max(at, 32 * scale), layout.height - 12);
    }
    context.textAlign = "right";
    for (const { at, label } of layout.dispersions) {
      line(area.left, at, area.right, at);
      context.fillText(label, area.left - 9, at + 4);
    }

    const shades = shadesOf(rampOf(style, "map"));
    for (let index = map.tokens.length - 1; index >= 0; index -= 1) {
      context.globalAlpha = layout.opacity[index];
      context.fillStyle = shades[Math.round(layout.shade[index] * SHADES)];
      context.beginPath();
      context.arc(layout.x[index], layout.y[index], layout.radius[index], 0, 7);
      context.fill();
    }
    context.globalAlpha = 1;

    context.lineJoin = "round";
    const trace = ({ points }: MapCurve): void => {
      context.beginPath();
      for (const [x, y] of points) context.lineTo(x, y);
      context.stroke();
    };
    context.lineWidth = CURVE_EDGE;
    context.strokeStyle = colour("field");
    layout.curves.forEach(trace);
    context.lineWidth = CURVE_WIDTH;
    context.strokeStyle = colour("field-text");
    for (const curve of layout.curves) {
      context.setLineDash(curve.dashed ? CURVE_DASHES : []);
      trace(curve);
    }
    context.setLineDash([]);

    context.textAlign = "left";
    context.lineWidth = 4;
    context.strokeStyle = colour("field");
    const write = (text: string, { x, y }: { x: number; y: number }): void => {
      context.strokeText(text, x, y);
      context.fillText(text, x, y);
    };
    context.fillStyle = colour("field-text");
    for (const curve of layout.curves) {
      context.font = `600 ${curve.size}px ${style.getPropertyValue("--cw-font-chrome")}`;
      write(curve.name, curve);
    }
    context.fillStyle = colour("map-word");
    for (const word of layout.words) {
      context.font = `400 ${word.size}px ${serif}`;
      write(map.tokens[word.index], word);
    }
  }

  #point(index: number) {
    const map = this.#map!;
    const random = this.#random.get(map.frequencies[index]);
    return {
      x: this.#layout!.x[index],
      y: this.#layout!.y[index],
      word: map.tokens[index],
      lines: [
        `${counted(map.frequencies[index], "occurrence", "occurrences")} in ${whole(map.documentFrequencies[index])} of ${whole(this.#documentCount)} texts`,
        `DP ${map.dispersions[index].toFixed(2)}`,
        ...(random === undefined ? [] : [`Random placement: ${random.toFixed(2)}`]),
      ],
    };
  }

  #step(from: number, key: string): number | null {
    if (key === "Home") return 0;
    if (key === "End") return this.#layout!.x.length - 1;
    return nearestInDirection(this.#layout!, from, key as Direction);
  }

  #wordAt(x: number, y: number): number | null {
    return this.#layout && nearestMark(this.#layout, x, y, ON_MARK) === null ? wordAt(this.#layout, x, y) : null;
  }

  #wordUnder(event: MouseEvent): number | null {
    const box = this.#plot.getBoundingClientRect();
    return this.#wordAt(event.clientX - box.left, event.clientY - box.top);
  }
}
