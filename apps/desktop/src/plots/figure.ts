/**
 * Defines the frame of a documentation figure: its title, statistics, drawing, and caption.
 *
 * Plot models supply data and marks, the renderer owns SVG construction, and standalone export
 * resolves the current theme into portable paint values.
 */
import { applyMountedFigureLayout } from "./layout";
import { serializeSvgWithResolvedTokens } from "./render";
import {
  expandViewBoxForContent,
  wrapSvgText,
  type SvgBounds,
  type SvgViewBox,
} from "./figure-text";

const SVG_NS = "http://www.w3.org/2000/svg";
const FIGURE_IDENTITY_HORIZONTAL_PADDING = 12;
const FIGURE_IDENTITY_PLOT_GAP = 14;
const FIGURE_IDENTITY_BLOCK_GAP = 6;
const FIGURE_IDENTITY_BOUNDS_PADDING = 8;

const figureMetadata = new WeakMap<HTMLElement, OverviewFigureOptions>();

export interface OverviewFigureOptions {
  id: string;
  title: string;
  subtitle: string;
  captionStats: string;
  captionDetail?: string;
  captionReading: string;
  layoutFamily?: "standard" | "profile" | "plane";
  renderSvg: () => SVGSVGElement;
}

export function createOverviewFigure(options: OverviewFigureOptions): HTMLElement {
  const figure = document.createElement("figure");
  figure.className = "cw-overview-figure";
  figure.dataset.figureId = options.id;
  figure.dataset.layoutFamily = options.layoutFamily ?? "standard";
  figure.setAttribute("role", "region");
  figure.setAttribute("aria-label", `${options.title}. ${options.subtitle}`);
  figureMetadata.set(figure, options);
  const initialSvg = options.renderSvg();

  const header = document.createElement("div");
  header.className = "cw-overview-figure-header";

  const titleBlock = document.createElement("div");
  titleBlock.className = "cw-overview-figure-title-block";
  titleBlock.setAttribute("aria-label", `${options.title}. ${options.subtitle}`);
  const title = document.createElement("h4");
  title.textContent = options.title;
  const subtitle = document.createElement("p");
  subtitle.className = "cw-overview-figure-subtitle";
  subtitle.textContent = options.subtitle;
  const stats = document.createElement("p");
  stats.className = "cw-overview-figure-stats";
  appendCaptionStats(stats, options.captionStats);
  titleBlock.append(title, subtitle, stats);

  header.append(titleBlock);

  const body = document.createElement("div");
  body.className = "cw-overview-figure-body";
  body.dataset.figureSvgMount = "true";
  body.appendChild(initialSvg);
  void document.fonts.ready.then(() => applyMountedFigureLayout(initialSvg));

  const caption = document.createElement("figcaption");
  caption.className = "cw-overview-figure-caption";
  const detail = options.captionDetail ? document.createElement("p") : null;
  if (detail) {
    detail.className = "cw-overview-figure-caption-detail";
    detail.textContent = options.captionDetail ?? "";
  }
  const reading = document.createElement("p");
  reading.className = "cw-overview-figure-caption-reading";
  reading.textContent = options.captionReading;
  if (detail) caption.append(detail);
  caption.append(reading);

  figure.append(header, body, caption);
  return figure;
}

export function overviewFigureSvgString(figure: HTMLElement): string | null {
  const svg = figure.querySelector<SVGSVGElement>(".cw-plot-svg");
  const options = figureMetadata.get(figure);
  if (!svg || !options) return null;
  const exportedSvg = svg.cloneNode(true) as SVGSVGElement;
  prepareStaticExportClone(exportedSvg);
  const exportMount = document.createElement("div");
  exportMount.className = "cw-plot-export-mount";
  exportMount.style.setProperty("--cw-plot-export-width", `${svg.viewBox.baseVal.width || 720}px`);
  exportMount.appendChild(exportedSvg);
  figure.appendChild(exportMount);
  try {
    decorateFigureSvg(exportedSvg, options);
    return serializeSvgWithResolvedTokens(exportedSvg);
  } finally {
    exportMount.remove();
  }
}

function decorateFigureSvg(svg: SVGSVGElement, options: OverviewFigureOptions): void {
  const viewBox = svg.viewBox.baseVal;
  const plot: SvgViewBox = {
    x: viewBox.x,
    y: viewBox.y,
    width: viewBox.width || 720,
    height: viewBox.height || 360,
  };
  const accessibleId = options.id.replace(/[^a-z0-9_-]+/gi, "-");
  const titleId = `${accessibleId}-export-title`;
  const descriptionId = `${accessibleId}-export-description`;
  const accessibleTitle = document.createElementNS(SVG_NS, "title");
  accessibleTitle.id = titleId;
  accessibleTitle.textContent = options.title;
  const accessibleDescription = document.createElementNS(SVG_NS, "desc");
  accessibleDescription.id = descriptionId;
  accessibleDescription.textContent = [
    options.title,
    options.subtitle,
    options.captionStats,
    options.captionDetail,
    options.captionReading,
  ].filter(Boolean).join(". ");
  svg.prepend(accessibleTitle, accessibleDescription);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-labelledby", `${titleId} ${descriptionId}`);
  svg.removeAttribute("aria-label");

  const identity = document.createElementNS(SVG_NS, "g");
  identity.setAttribute("class", "cw-plot-figure-identity");
  identity.setAttribute("aria-hidden", "true");
  const title = createSvgText("cw-plot-figure-title");
  const subtitle = createSvgText("cw-plot-figure-subtitle");
  const stats = createSvgText("cw-plot-figure-stats");
  const detail = options.captionDetail
    ? createSvgText("cw-plot-figure-detail")
    : null;
  const reading = createSvgText("cw-plot-figure-reading");
  identity.append(title, subtitle, stats);
  if (detail) identity.append(detail);
  identity.append(reading);
  svg.appendChild(identity);

  const textX = plot.x + FIGURE_IDENTITY_HORIZONTAL_PADDING;
  const maxTextWidth = plot.width - (FIGURE_IDENTITY_HORIZONTAL_PADDING * 2);
  const titleLayout = prepareTextLayout(title, options.title, maxTextWidth);
  const subtitleLayout = prepareTextLayout(subtitle, options.subtitle, maxTextWidth);
  const statsLayout = prepareTextLayout(stats, options.captionStats, maxTextWidth);
  const detailLayout = detail && options.captionDetail
    ? prepareTextLayout(detail, options.captionDetail, maxTextWidth)
    : null;
  const readingLayout = prepareTextLayout(reading, options.captionReading, maxTextWidth);

  const topLayouts = [titleLayout, subtitleLayout, statsLayout];
  const topHeight = totalTextHeight(topLayouts);
  let topY = plot.y - FIGURE_IDENTITY_PLOT_GAP - topHeight;
  const fallbackBounds: SvgBounds[] = [];
  for (const layout of topLayouts) {
    fallbackBounds.push(positionTextLayout(layout, textX, topY + layout.fontSize));
    topY += textLayoutHeight(layout) + FIGURE_IDENTITY_BLOCK_GAP;
  }

  const bottomLayouts = [detailLayout, readingLayout].filter(
    (layout): layout is PreparedTextLayout => layout !== null,
  );
  let bottomY = plot.y + plot.height + FIGURE_IDENTITY_PLOT_GAP;
  for (const layout of bottomLayouts) {
    fallbackBounds.push(positionTextLayout(layout, textX, bottomY + layout.fontSize));
    bottomY += textLayoutHeight(layout) + FIGURE_IDENTITY_BLOCK_GAP;
  }

  const measuredBounds = [title, subtitle, stats, ...(detail ? [detail] : []), reading]
    .map((element, index) => svgTextBounds(element) ?? fallbackBounds[index]!);
  const expanded = expandViewBoxForContent(plot, measuredBounds, FIGURE_IDENTITY_BOUNDS_PADDING);
  svg.setAttribute("viewBox", `${expanded.x} ${expanded.y} ${expanded.width} ${expanded.height}`);
  const background = document.createElementNS(SVG_NS, "rect");
  background.setAttribute("class", "cw-plot-export-background");
  background.setAttribute("x", String(expanded.x));
  background.setAttribute("y", String(expanded.y));
  background.setAttribute("width", String(expanded.width));
  background.setAttribute("height", String(expanded.height));
  svg.insertBefore(background, accessibleDescription.nextSibling);
}

function prepareStaticExportClone(svg: SVGSVGElement): void {
  svg.classList.add("cw-plot-export-static");
  for (const element of [svg, ...Array.from(svg.querySelectorAll<SVGElement>("*"))]) {
    const inlineStyle = element.getAttribute("style");
    if (inlineStyle === null) continue;
    const staticStyle = inlineStyle.split(";")
      .map(declaration => declaration.trim())
      .filter(Boolean)
      .filter(declaration => !/^(?:--cw-plot-stagger|animation|animation-delay|transition)\s*:/.test(declaration))
      .join("; ");
    if (staticStyle) element.setAttribute("style", `${staticStyle};`);
    else element.removeAttribute("style");
  }
}

interface PreparedTextLayout {
  element: SVGTextElement;
  lines: string[];
  widths: number[];
  fontSize: number;
  lineHeight: number;
}

function createSvgText(className: string): SVGTextElement {
  const element = document.createElementNS(SVG_NS, "text");
  element.setAttribute("class", className);
  return element;
}

function prepareTextLayout(
  element: SVGTextElement,
  value: string,
  maxWidth: number,
): PreparedTextLayout {
  const style = window.getComputedStyle(element);
  const fontSize = cssPixelValue(style.fontSize, 12);
  const lineHeight = cssPixelValue(style.lineHeight, fontSize * 1.35);
  const measure = (candidate: string): number => {
    element.textContent = candidate;
    return element.getComputedTextLength();
  };
  const lines = wrapSvgText(value, maxWidth, measure);
  const widths = lines.map(measure);
  element.replaceChildren();
  return { element, lines, widths, fontSize, lineHeight };
}

function positionTextLayout(
  layout: PreparedTextLayout,
  x: number,
  firstBaseline: number,
): SvgBounds {
  layout.element.setAttribute("x", String(x));
  layout.element.setAttribute("y", String(firstBaseline));
  layout.lines.forEach((line, index) => {
    const tspan = document.createElementNS(SVG_NS, "tspan");
    tspan.setAttribute("x", String(x));
    tspan.setAttribute("y", String(firstBaseline + (index * layout.lineHeight)));
    tspan.textContent = line;
    layout.element.appendChild(tspan);
  });
  return {
    x,
    y: firstBaseline - layout.fontSize,
    width: Math.max(0, ...layout.widths),
    height: textLayoutHeight(layout),
  };
}

function totalTextHeight(layouts: PreparedTextLayout[]): number {
  return layouts.reduce((total, layout) => total + textLayoutHeight(layout), 0)
    + (Math.max(0, layouts.length - 1) * FIGURE_IDENTITY_BLOCK_GAP);
}

function textLayoutHeight(layout: PreparedTextLayout): number {
  if (layout.lines.length === 0) return 0;
  return layout.fontSize + ((layout.lines.length - 1) * layout.lineHeight);
}

function svgTextBounds(element: SVGTextElement): SvgBounds | null {
  try {
    const bounds = element.getBBox();
    if ([bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) {
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    }
  } catch {
    // The logical line layout remains a deterministic fallback when SVG bounds are unavailable.
  }
  return null;
}

function cssPixelValue(value: string, fallback: number): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function appendCaptionStats(container: HTMLElement, value: string): void {
  const numericPattern = /(\(?[~>=]*\d[\d,]*(?:\.\d+)?(?:-\d[\d,]*(?:\.\d+)?)?(?:%|x)?\)?)/g;
  let lastIndex = 0;
  for (const match of value.matchAll(numericPattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      container.appendChild(createCaptionStatSpan(value.slice(lastIndex, index), "cw-overview-figure-caption-metric"));
    }
    container.appendChild(createCaptionStatSpan(match[0], "cw-overview-figure-caption-value"));
    lastIndex = index + match[0].length;
  }
  if (lastIndex < value.length) {
    container.appendChild(createCaptionStatSpan(value.slice(lastIndex), "cw-overview-figure-caption-metric"));
  }
}

function createCaptionStatSpan(text: string, className: string): HTMLElement {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}
