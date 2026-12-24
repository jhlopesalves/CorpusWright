/**
 * Figures of the Corpus screen as files.
 *
 * A file has a white background, dark ink and common fonts whatever the theme of the application.
 * The title and the caption that surround the figure on screen are written inside it.
 */
import { wrapSvgText } from "../../../plots/figure-text";
import { serializeSvgWithResolvedTokens } from "../../../plots/render";
import { saveSvgFile } from "../../../plots/save-svg";
import { html, svg } from "./markup";
import type { Drawing } from "./figures";

const MARGIN = 20;

/** An element out of sight whose colours and fonts are those of a file. */
export function withFileColours<Result>(owner: HTMLElement, use: (mount: HTMLElement) => Result): Result {
  const mount = html("div", {
    class: "corpus-file",
    "data-theme": "wright-light",
    // The part is named again, so that its colour is that of the light theme.
    "data-part": owner.closest<HTMLElement>("[data-part]")?.dataset.part,
    "aria-hidden": "true",
  });
  owner.append(mount);
  try {
    return use(mount);
  } finally {
    mount.remove();
  }
}

export function measureWith(font: string, weight = 400): (text: string, size?: number) => number {
  const context = document.createElement("canvas").getContext("2d");
  return (text, size = 13) => {
    if (!context) return text.length * size * 0.55;
    context.font = `${weight} ${size}px ${font}`;
    return context.measureText(text).width;
  };
}

export interface FileText {
  title: string;
  caption: string;
}

/** Put a title above the marks and a caption below, on a white page. */
export function drawFile(
  { width, height, marks }: Pick<Drawing, "width" | "height" | "marks">,
  { title, caption }: FileText,
  scale: number,
  font: string,
): SVGSVGElement {
  const measure = measureWith(font);
  const captionSize = 13.5 * scale;
  const lines = caption ? wrapSvgText(caption, width, (value) => measure(value, captionSize)) : [];
  const top = MARGIN + 34 * scale;
  const captionTop = top + height + 26 * scale;
  const total = {
    width: width + MARGIN * 2,
    height: captionTop + (lines.length > 0 ? (lines.length - 1) * captionSize * 1.5 : -26 * scale) + MARGIN,
  };
  return svg("svg", {
    class: "corpus-plot",
    viewBox: `0 0 ${total.width.toFixed(1)} ${total.height.toFixed(1)}`,
    width: total.width,
    height: total.height,
  },
    svg("title", {}, title),
    svg("rect", { class: "corpus-file-page", width: total.width, height: total.height }),
    svg("text", { class: "corpus-file-title", x: MARGIN, y: MARGIN + 14 * scale }, title),
    svg("g", { transform: `translate(${MARGIN} ${top})` }, ...marks),
    ...lines.map((line, index) =>
      svg("text", { x: MARGIN, y: captionTop + index * captionSize * 1.5 }, line)),
  );
}

const fileName = (title: string): string =>
  `${title.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.svg`;

/** The figure as the text of an SVG file. */
export function figureFile(owner: HTMLElement, drawing: Drawing, words: FileText, scale: number): string {
  return withFileColours(owner, (mount) => {
    const font = getComputedStyle(mount).getPropertyValue("--cw-font-chrome");
    const file = drawFile(
      { ...drawing, marks: drawing.marks.map((mark) => mark.cloneNode(true) as SVGElement) }, words, scale, font,
    );
    file.querySelectorAll(".has-chosen, .is-chosen").forEach((mark) => mark.classList.remove("has-chosen", "is-chosen"));
    mount.append(file);
    return serializeSvgWithResolvedTokens(file);
  });
}

export function saveFigure(title: string, content: () => string): Promise<void> {
  return saveSvgFile(fileName(title), content);
}
