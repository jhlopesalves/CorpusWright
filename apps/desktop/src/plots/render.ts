/**
 * Renders the figure grammar into SVG.
 *
 * Rendering is derived from the supplied model. Theme resolution for portable export happens on a
 * clone, leaving the mounted figure unchanged.
 */
import {
  DENSITY_RAMP_STEPS,
  labelLineHeight,
  labelTextLines,
  placeAxisTickLabels,
} from "./model";
import {
  hasNonPortableSvgPaint,
  hasUnresolvedCssVariables,
  normalizeComputedSvgPaint,
} from "./svg-export";
import type {
  CoverageGeometry,
  CompositionStripGeometry,
  DispersionGeometry,
  DistributionDiagnosticGeometry,
  DispersionPlaneGeometry,
  LexicalSpectrumGeometry,
  PlotBarGeometry,
  PlotBox,
  PlotFittedRangeGeometry,
  PlotLabelGeometry,
  PlotLegendItem,
  PlotLineGeometry,
  PlotPathGeometry,
  PlotPointGeometry,
  PlotPointShape,
  PlotScale,
  PlotTick,
  RankFrequencyGeometry,
  VocabularyGrowthGeometry,
} from "./model";

const SVG_NS = "http://www.w3.org/2000/svg";

export function renderRankFrequencySvg(plotId: string, geometry: RankFrequencyGeometry, yAxisLabel: string): SVGSVGElement {
  const svg = createBaseSvg(plotId, geometry.box);
  renderDefinitions(svg, plotId);
  if (geometry.fittedRange) renderFittedRange(svg, geometry.fittedRange);
  renderAxes(svg, geometry.box, geometry.xScale, geometry.yScale, geometry.xTicks, geometry.yTicks, {
    x: "Rank (log scale)",
    y: yAxisLabel,
    valueAxis: "y",
  });
  if (geometry.fitPath) renderPath(svg, geometry.fitPath, plotId);
  if (geometry.zeroLine) renderLine(svg, geometry.zeroLine);
  renderPoints(svg, geometry.points, "cw-plot-point");
  renderSvgLegend(svg, geometry.box, geometry.legend);
  renderLabels(svg, geometry.labels);
  return svg;
}

function renderZeroTokenSummary(svg: SVGSVGElement, geometry: DistributionDiagnosticGeometry): void {
  const summary = geometry.zeroTokenSummary;
  if (!summary) return;
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-zero-token-summary");
  const background = createSvgElement("rect");
  setAttrs(background, {
    x: summary.x,
    y: summary.y,
    width: summary.width,
    height: summary.height,
    rx: 4,
    class: "cw-plot-zero-token-summary-bg",
  });
  const count = createSvgElement("text");
  setAttrs(count, { x: summary.x + 6, y: summary.y + 14, class: "cw-plot-zero-token-summary-count" });
  count.textContent = `${summary.count.toLocaleString("en-US")} zero-token`;
  const detail = createSvgElement("text");
  setAttrs(detail, { x: summary.x + 6, y: summary.y + 27, class: "cw-plot-zero-token-summary-detail" });
  detail.textContent = summary.count === 1 ? "document" : "documents";
  group.append(background, count, detail);
  svg.appendChild(group);
}

export function renderVocabularyGrowthSvg(plotId: string, geometry: VocabularyGrowthGeometry): SVGSVGElement {
  const svg = createBaseSvg(plotId, geometry.box);
  renderDefinitions(svg, plotId);
  renderAxes(svg, geometry.box, geometry.xScale, geometry.yScale, geometry.xTicks, geometry.yTicks, {
    x: geometry.xScale.kind === "log" ? "Cumulative tokens (log scale)" : "Cumulative tokens",
    y: geometry.yScale.kind === "log" ? "Cumulative types (log scale)" : "Cumulative types",
    valueAxis: "y",
  });
  if (geometry.areaPath) renderPath(svg, geometry.areaPath, plotId);
  if (geometry.linePath) renderPath(svg, geometry.linePath, plotId);
  if (geometry.fitPath) renderPath(svg, geometry.fitPath, plotId);
  renderPoints(svg, geometry.points, "cw-plot-point is-panel-stroked");
  renderSvgLegend(svg, geometry.box, geometry.legend);
  renderLabels(svg, geometry.labels);
  return svg;
}

export function renderLexicalSpectrumSvg(plotId: string, geometry: LexicalSpectrumGeometry): SVGSVGElement {
  const svg = createBaseSvg(plotId, geometry.box);
  renderDefinitions(svg, plotId);
  if (geometry.compositionStrip) renderCompositionStrip(svg, geometry.compositionStrip);
  renderLexicalSpectrumBands(svg, geometry);
  renderAxes(svg, geometry.box, geometry.xScale, geometry.yScale, geometry.xTicks, geometry.yTicks, {
    x: "frequency",
    y: geometry.yAxisLabel,
    valueAxis: "y",
  });
  renderPoints(svg, geometry.points, "cw-plot-point");
  renderLabels(svg, geometry.labels);
  return svg;
}

export function renderCoverageSvg(plotId: string, geometry: CoverageGeometry): SVGSVGElement {
  const svg = createBaseSvg(plotId, geometry.box);
  renderDefinitions(svg, plotId);
  if (geometry.compositionStrip) renderCompositionStrip(svg, geometry.compositionStrip);
  renderAxes(svg, geometry.box, geometry.xScale, geometry.yScale, geometry.xTicks, geometry.yTicks, {
    x: geometry.xScale.kind === "log" ? "Top k types (log scale)" : "Share of vocabulary",
    y: "token coverage",
    valueAxis: "y",
  });
  if (geometry.areaPath) renderPath(svg, geometry.areaPath, plotId);
  if (geometry.linePath) renderPath(svg, geometry.linePath, plotId);
  renderPoints(svg, geometry.milestones, "cw-plot-point is-panel-stroked");
  if (geometry.halfCrossing) {
    renderLine(svg, {
      x1: geometry.box.margin.left,
      y1: geometry.halfCrossing.targetY,
      x2: geometry.box.width - geometry.box.margin.right,
      y2: geometry.halfCrossing.targetY,
      className: "cw-plot-coverage-target",
    });
    renderPoints(svg, [{
      x: geometry.halfCrossing.x,
      y: geometry.halfCrossing.y,
      rawX: geometry.halfCrossing.k,
      rawY: geometry.halfCrossing.share,
      datum: { k: geometry.halfCrossing.k, share: geometry.halfCrossing.share },
      className: "cw-plot-coverage-crossing",
      title: `${Math.round(geometry.halfCrossing.targetShare * 100)}% target crossing`,
    }], "cw-plot-point is-panel-stroked");
  }
  renderLabels(svg, geometry.labels);
  return svg;
}

export function renderDispersionSvg(plotId: string, geometry: DispersionGeometry): SVGSVGElement {
  const svg = createBaseSvg(plotId, geometry.box);
  renderDefinitions(svg, plotId);
  renderAxes(svg, geometry.box, geometry.xScale, null, geometry.xTicks, [], {
    x: geometry.xAxisLabel,
    y: "",
    valueAxis: "x",
  });
  for (const divider of geometry.dividers) renderLine(svg, divider);
  if (geometry.compositionStrip) renderCompositionStrip(svg, geometry.compositionStrip);
  for (const stem of geometry.stems) renderLine(svg, stem);
  renderPoints(svg, geometry.points, "cw-plot-point is-panel-stroked is-lollipop");
  renderDispersionCumulativeCallout(svg, geometry);
  renderLabels(svg, geometry.labels);
  return svg;
}

function renderDispersionCumulativeCallout(svg: SVGSVGElement, geometry: DispersionGeometry): void {
  if (!geometry.cumulativeCallout) return;
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-dispersion-cumulative");
  const callout = geometry.cumulativeCallout;
  const title = createSvgElement("text");
  setAttrs(title, { x: callout.x, y: callout.y + 17, class: "cw-plot-cumulative-callout-title" });
  title.textContent = callout.title;
  const detail = createSvgElement("text");
  setAttrs(detail, { x: callout.x, y: callout.y + 33, class: "cw-plot-cumulative-callout-detail" });
  detail.textContent = callout.detail;
  group.append(title, detail);
  svg.appendChild(group);
}

export function renderDispersionPlaneSvg(plotId: string, geometry: DispersionPlaneGeometry): SVGSVGElement {
  const svg = createBaseSvg(plotId, geometry.box);
  renderDefinitions(svg, plotId);
  renderAxes(svg, geometry.box, geometry.xScale, geometry.yScale, geometry.xTicks, geometry.yTicks, {
    x: geometry.xAxisLabel,
    y: "Gries's DP",
    valueAxis: "y",
  });
  renderPlaneMarginals(svg, geometry);
  renderDensityCells(svg, geometry);
  for (const line of geometry.thresholdLines) renderLine(svg, line);
  renderLabels(svg, geometry.quadrantLabels);
  renderLabels(svg, geometry.thresholdLabels);
  renderPlaneWitnesses(svg, geometry);
  renderLabels(svg, geometry.labels);
  renderPlaneDensityLegend(svg, geometry);
  return svg;
}

export function renderDistributionDiagnosticSvg(
  plotId: string,
  geometry: DistributionDiagnosticGeometry,
): SVGSVGElement {
  const svg = createBaseSvg(plotId, geometry.box);
  renderDefinitions(svg, plotId);
  if (geometry.compositionStrip) renderCompositionStrip(svg, geometry.compositionStrip);
  if (geometry.iqrBand) renderRect(svg, geometry.iqrBand);
  renderAxes(
    svg,
    geometry.box,
    geometry.xScale,
    geometry.yScale,
    geometry.xTicks,
    geometry.yTicks,
    { x: geometry.xAxisLabel, y: geometry.yAxisLabel, valueAxis: "y" },
  );
  renderBars(svg, geometry.bars, "cw-plot-bar");
  if (geometry.linePath) renderPath(svg, geometry.linePath, plotId);
  if (geometry.medianLine) renderLine(svg, geometry.medianLine);
  if (geometry.view !== "ecdf") renderPoints(svg, geometry.points, "cw-plot-point");
  renderPoints(svg, geometry.witnesses, "cw-plot-point cw-plot-distribution-witness");
  if (geometry.referencePath) renderPath(svg, geometry.referencePath, plotId);
  renderSvgLegend(svg, geometry.box, geometry.legend);
  renderZeroTokenSummary(svg, geometry);
  renderLabels(svg, geometry.labels);
  return svg;
}

export function serializeSvgWithResolvedTokens(svg: SVGSVGElement): string {
  // Computed styles are copied to the clone before serialisation. The resulting SVG carries explicit
  // paint and typography values and remains stable outside the application stylesheet.
  const paintProperties = new Set(["fill", "stroke", "stop-color", "color"]);
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const originalElements = [svg, ...Array.from(svg.querySelectorAll<SVGElement>("*"))];
  const cloneElements = [clone, ...Array.from(clone.querySelectorAll<SVGElement>("*"))];
  for (let index = 0; index < originalElements.length; index += 1) {
    const original = originalElements[index]!;
    const cloned = cloneElements[index]!;
    const style = window.getComputedStyle(original);
    for (const property of [
      "fill",
      "fill-opacity",
      "filter",
      "opacity",
      "stop-color",
      "stop-opacity",
      "stroke",
      "stroke-dasharray",
      "stroke-dashoffset",
      "stroke-linecap",
      "stroke-linejoin",
      "stroke-opacity",
      "stroke-width",
      "color",
      "display",
      "font-family",
      "font-size",
      "font-style",
      "font-variant",
      "font-variant-numeric",
      "font-weight",
      "letter-spacing",
      "paint-order",
      "shape-rendering",
      "text-anchor",
      "vector-effect",
    ]) {
      const value = style.getPropertyValue(property);
      if (property === "display" && value !== "none") continue;
      if (value) cloned.style.setProperty(property, paintProperties.has(property) ? normalizeComputedSvgPaint(value) : value);
    }
    for (const property of Array.from(cloned.style)) {
      if (property.startsWith("--")) cloned.style.removeProperty(property);
    }
  }
  clone.setAttribute("xmlns", SVG_NS);
  const serialized = new XMLSerializer().serializeToString(clone);
  if (hasUnresolvedCssVariables(serialized)) {
    throw new Error("Standalone SVG export contains unresolved CSS variables");
  }
  if (hasNonPortableSvgPaint(serialized)) {
    throw new Error("Standalone SVG export contains non-portable paint");
  }
  return serialized;
}

function createBaseSvg(plotId: string, box: PlotBox): SVGSVGElement {
  const svg = createSvgElement("svg");
  setAttrs(svg, {
    class: "cw-plot-svg",
    role: "group",
    viewBox: `0 0 ${box.width} ${box.height}`,
    "data-plot-id": plotId,
    "data-plot-inner-left": box.margin.left,
    "data-plot-inner-top": box.margin.top,
    "data-plot-inner-right": box.width - box.margin.right,
    "data-plot-inner-bottom": box.height - box.margin.bottom,
  });
  return svg;
}

function renderDefinitions(svg: SVGSVGElement, plotId: string): void {
  const defs = createSvgElement("defs");

  const filter = createSvgElement("filter");
  setAttrs(filter, {
    id: `${plotId}-glow`,
    x: "-12%",
    y: "-20%",
    width: "124%",
    height: "140%",
  });
  const blur = createSvgElement("feGaussianBlur");
  setAttrs(blur, { stdDeviation: 3.2 });
  filter.appendChild(blur);

  const gradient = createSvgElement("linearGradient");
  setAttrs(gradient, {
    id: `${plotId}-area`,
    x1: "0",
    y1: "0",
    x2: "0",
    y2: "1",
  });
  for (const [offset, opacity] of [["0%", "0.30"], ["68%", "0.06"], ["100%", "0"]] as const) {
    const stop = createSvgElement("stop");
    setAttrs(stop, {
      offset,
      class: "cw-plot-area-stop",
      "stop-opacity": opacity,
    });
    gradient.appendChild(stop);
  }

  defs.append(filter, gradient);
  svg.appendChild(defs);
}

function renderAxes(
  svg: SVGSVGElement,
  box: PlotBox,
  xScale: PlotScale,
  yScale: PlotScale | null,
  xTicks: PlotTick[],
  yTicks: PlotTick[],
  labels: { x: string; y: string; valueAxis: "x" | "y" },
): void {
  const grid = createSvgElement("g");
  grid.setAttribute("class", "cw-plot-grid");
  for (const tick of yTicks.filter((candidate) => candidate.major)) {
    const line = createSvgElement("line");
    setAttrs(line, {
      x1: box.margin.left,
      y1: tick.position,
      x2: box.width - box.margin.right,
      y2: tick.position,
      class: labels.valueAxis === "y" ? "cw-plot-grid-value" : "cw-plot-grid-context",
    });
    grid.appendChild(line);
  }
  for (const tick of xTicks.filter((candidate) => candidate.major)) {
    const line = createSvgElement("line");
    setAttrs(line, {
      x1: tick.position,
      y1: box.margin.top,
      x2: tick.position,
      y2: box.height - box.margin.bottom,
      class: labels.valueAxis === "x" ? "cw-plot-grid-value" : "cw-plot-grid-context",
    });
    grid.appendChild(line);
  }
  svg.appendChild(grid);

  renderLine(svg, {
    x1: box.margin.left,
    y1: box.height - box.margin.bottom,
    x2: box.width - box.margin.right,
    y2: box.height - box.margin.bottom,
    className: "cw-plot-axis-baseline",
  });
  renderLine(svg, {
    x1: box.margin.left,
    y1: box.margin.top,
    x2: box.margin.left,
    y2: box.height - box.margin.bottom,
    className: "cw-plot-axis-baseline",
  });

  renderTickLabels(svg, xTicks, "x", box, xScale.kind);
  if (yScale) renderTickLabels(svg, yTicks, "y", box, yScale.kind);
  renderAxisTitles(svg, box, labels.x, labels.y);
}

function renderTickLabels(
  svg: SVGSVGElement,
  ticks: PlotTick[],
  axis: "x" | "y",
  box: PlotBox,
  scaleKind: "linear" | "log",
): void {
  const visibleLabels = placeAxisTickLabels(ticks, axis, box);
  const visibleByTick = new Map(visibleLabels.map((label) => [label.tick, label]));
  for (const tick of ticks) {
    if (tick.major && (tick.label || tick.accessibleLabel)) renderAxisTickMark(svg, tick, axis, box);
    if (!tick.major && (scaleKind === "log" || scaleKind === "linear")) {
      const mark = createSvgElement("line");
      if (axis === "x") {
        setAttrs(mark, {
          x1: tick.position,
          y1: box.height - box.margin.bottom,
          x2: tick.position,
          y2: box.height - box.margin.bottom + 4,
          class: "cw-plot-minor-tick",
        });
      } else {
        setAttrs(mark, {
          x1: box.margin.left - 4,
          y1: tick.position,
          x2: box.margin.left,
          y2: tick.position,
          class: "cw-plot-minor-tick",
        });
      }
      svg.appendChild(mark);
      continue;
    }
    const label = visibleByTick.get(tick);
    if (!label) continue;
    const text = createSvgElement("text");
    setAttrs(text, {
      x: label.x,
      y: label.y,
      class: "cw-plot-tick-label",
      "text-anchor": label.anchor,
    });
    text.textContent = label.text;
    svg.appendChild(text);
  }
}

function renderAxisTickMark(svg: SVGSVGElement, tick: PlotTick, axis: "x" | "y", box: PlotBox): void {
  const mark = createSvgElement("line");
  if (axis === "x") {
    setAttrs(mark, {
      x1: tick.position,
      y1: box.height - box.margin.bottom,
      x2: tick.position,
      y2: box.height - box.margin.bottom + 4,
      class: "cw-plot-axis-tick",
    });
  } else {
    setAttrs(mark, {
      x1: box.margin.left - 4,
      y1: tick.position,
      x2: box.margin.left,
      y2: tick.position,
      class: "cw-plot-axis-tick",
    });
  }
  const title = createSvgElement("title");
  title.textContent = tick.accessibleLabel ?? tick.label;
  mark.appendChild(title);
  svg.appendChild(mark);
}

export function renderSvgLegend(svg: SVGSVGElement, box: PlotBox, items: PlotLegendItem[]): void {
  if (items.length === 0) return;
  const rowHeight = 16;
  const padding = 8;
  const maxTextLength = Math.max(...items.map((item) => item.label.length));
  const width = Math.min(box.innerWidth, Math.max(116, maxTextLength * 6.6 + 34));
  const height = items.length * rowHeight + padding * 2;
  const x = box.width - box.margin.right - width;
  const y = box.margin.top + 8;
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-legend");
  const background = createSvgElement("rect");
  setAttrs(background, { x, y, width, height, rx: 4, class: "cw-plot-legend-bg" });
  group.appendChild(background);
  for (const [index, item] of items.entries()) {
    const rowY = y + padding + rowHeight * index + rowHeight / 2;
    const swatch = renderLegendSwatch(item, x + padding + 7.5, rowY);
    const text = createSvgElement("text");
    setAttrs(text, {
      x: x + padding + 21,
      y: rowY + 4,
      class: "cw-plot-legend-label",
    });
    text.textContent = item.label;
    group.append(swatch, text);
  }
  svg.appendChild(group);
}

function renderLegendSwatch(item: PlotLegendItem, x: number, y: number): SVGElement {
  const kind = item.kind ?? "line";
  const className = `cw-plot-legend-swatch ${item.className ?? ""} ${item.dashed ? "is-dashed" : ""} ${item.hollow ? "is-hollow" : ""}`.trim();
  if (kind === "point") {
    return createPointShapeElement(item.shape ?? "circle", x, y, 0, className);
  }
  if (kind === "density" || kind === "composition") {
    if (kind === "density") {
      const group = createSvgElement("g");
      group.setAttribute("class", `${className} is-density`);
      for (let index = 0; index < DENSITY_RAMP_STEPS; index += 1) {
        const step = createSvgElement("rect");
        setAttrs(step, {
          x: x - 7.5 + index * (15 / DENSITY_RAMP_STEPS),
          y: y - 4,
          width: 15 / DENSITY_RAMP_STEPS,
          height: 8,
          class: `cw-plot-density-legend-step is-step-${index}`,
        });
        group.appendChild(step);
      }
      return group;
    }
    const rect = createSvgElement("rect");
    setAttrs(rect, {
      x: x - 7.5,
      y: y - 4,
      width: 15,
      height: 8,
      rx: kind === "composition" ? 1 : 0,
      class: `${className} is-${kind}`,
    });
    return rect;
  }
  const line = createSvgElement("line");
  setAttrs(line, {
    x1: x - 7.5,
    y1: y,
    x2: x + 7.5,
    y2: y,
    class: `${className} ${kind === "threshold" ? "is-threshold" : ""}`.trim(),
  });
  return line;
}

function renderAxisTitles(svg: SVGSVGElement, box: PlotBox, xLabel: string, yLabel: string): void {
  const xTitle = createSvgElement("text");
  setAttrs(xTitle, {
    x: box.margin.left + box.innerWidth / 2,
    y: box.height - 13,
    class: "cw-plot-axis-title",
    "text-anchor": "middle",
  });
  xTitle.textContent = xLabel;
  svg.appendChild(xTitle);

  if (!yLabel) return;
  const yTitle = createSvgElement("text");
  setAttrs(yTitle, {
    x: 16,
    y: box.margin.top + box.innerHeight / 2,
    class: "cw-plot-axis-title",
    transform: `rotate(-90 16 ${box.margin.top + box.innerHeight / 2})`,
    "text-anchor": "middle",
  });
  yTitle.textContent = yLabel;
  svg.appendChild(yTitle);
}

function renderPath(svg: SVGSVGElement, path: PlotPathGeometry, plotId: string): void {
  if (path.className.includes("cw-plot-line-glow")) {
    const halo = createSvgElement("path");
    setAttrs(halo, {
      d: path.d,
      class: `${path.className} cw-plot-line-halo`,
      filter: `url(#${plotId}-glow)`,
    });
    svg.appendChild(halo);
  }
  const element = createSvgElement("path");
  const className = path.className.includes("cw-plot-area") ? path.className : `${path.className} cw-plot-animated-path`;
  setAttrs(element, {
    d: path.d,
    class: className,
  });
  if (path.className.includes("cw-plot-area")) {
    element.setAttribute("fill", `url(#${plotId}-area)`);
  }
  svg.appendChild(element);
}

function renderPoints(svg: SVGSVGElement, points: Array<PlotPointGeometry>, baseClass: string): void {
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-points");
  points.forEach((point, index) => {
    const className = [
      baseClass,
      point.rampIndex !== undefined ? `cw-plot-ramp-${point.rampIndex}` : "",
      point.excluded ? "is-excluded" : "",
      point.className ?? "",
    ].filter(Boolean).join(" ");
    const mark = createPointShapeElement(
      point.shape ?? "circle",
      point.x,
      point.y,
      point.radius === undefined
        ? baseClass.includes("is-lollipop") ? 0.8 : 0
        : point.radius - 4.3,
      className,
    );
    setAttrs(mark, {
      class: className,
      "aria-label": point.ariaLabel ?? point.title,
      "data-point-shape": point.shape ?? "circle",
      style: [
        `--cw-plot-stagger: ${Math.min(index, 60) * 8}ms`,
        `--cw-plot-fill-opacity: ${point.fillOpacity ?? 0.82}`,
      ].filter(Boolean).join("; "),
    });
    group.appendChild(mark);
  });
  svg.appendChild(group);
}

function createPointShapeElement(
  shape: PlotPointShape,
  x: number,
  y: number,
  sizeAdjustment: number,
  className: string,
): SVGElement {
  if (shape === "circle") {
    const circle = createSvgElement("circle");
    setAttrs(circle, { cx: x, cy: y, r: 4.3 + sizeAdjustment, class: className });
    return circle;
  }
  const path = createSvgElement("path");
  const squareHalf = 3.8 + sizeAdjustment * 0.7;
  const diamondHalf = 5.4 + sizeAdjustment;
  const triangleHalf = 5.8 + sizeAdjustment;
  const triangleTop = y - 5.8 - sizeAdjustment;
  const triangleBottom = y + 4.2 + sizeAdjustment * 0.7;
  const d = shape === "square"
    ? `M${x - squareHalf} ${y - squareHalf}H${x + squareHalf}V${y + squareHalf}H${x - squareHalf}Z`
    : shape === "diamond"
      ? `M${x} ${y - diamondHalf}L${x + diamondHalf} ${y}L${x} ${y + diamondHalf}L${x - diamondHalf} ${y}Z`
      : `M${x} ${triangleTop}L${x + triangleHalf} ${triangleBottom}L${x - triangleHalf} ${triangleBottom}Z`;
  setAttrs(path, { d, class: className });
  return path;
}

export function renderCompositionStrip(svg: SVGSVGElement, geometry: CompositionStripGeometry): void {
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-composition-strip");
  geometry.segments.forEach((segment, index) => {
    const rect = createSvgElement("rect");
    setAttrs(rect, {
      x: segment.x,
      y: segment.y,
      width: Math.max(0, segment.width),
      height: segment.height,
      class: [
        "cw-plot-composition-segment",
        segment.datum.rampIndex !== undefined ? `cw-plot-ramp-${segment.datum.rampIndex}` : "",
        segment.datum.className ?? "",
        segment.width > 0 ? "" : "is-zero",
      ].filter(Boolean).join(" "),
      "aria-label": `${segment.title}, ${segment.details.join(", ")}`,
      "data-composition-index": index,
    });
    group.appendChild(rect);
    const entry = createSvgElement("g");
    entry.setAttribute("class", [
      "cw-plot-composition-entry",
      segment.datum.rampIndex !== undefined ? `cw-plot-ramp-${segment.datum.rampIndex}` : "",
      segment.datum.className ?? "",
    ].filter(Boolean).join(" "));
    entry.dataset.segmentIndex = String(index);
    entry.dataset.segmentX = String(segment.x);
    entry.dataset.segmentY = String(segment.y);
    entry.dataset.segmentWidth = String(segment.width);
    entry.dataset.segmentHeight = String(segment.height);
    const marker = createSvgElement("circle");
    setAttrs(marker, {
      r: 3.5,
      class: [
        "cw-plot-composition-entry-marker",
        segment.datum.rampIndex !== undefined ? `cw-plot-ramp-${segment.datum.rampIndex}` : "",
        segment.datum.className ?? "",
      ].filter(Boolean).join(" "),
    });
    const category = createSvgElement("text");
    setAttrs(category, { class: "cw-plot-composition-label is-category", "text-anchor": "middle" });
    category.textContent = segment.datum.label;
    const detail = createSvgElement("text");
    setAttrs(detail, { class: "cw-plot-composition-label is-detail", "text-anchor": "middle" });
    detail.textContent = segment.staticDetail;
    entry.append(marker, category, detail);
    group.appendChild(entry);
  });
  svg.appendChild(group);
}

function renderLexicalSpectrumBands(svg: SVGSVGElement, geometry: LexicalSpectrumGeometry): void {
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-spectrum-bands");
  for (const band of geometry.bands) {
    const rect = createSvgElement("rect");
    setAttrs(rect, {
      x: band.x,
      y: geometry.box.margin.top,
      width: band.width,
      height: geometry.box.innerHeight,
      class: `cw-plot-spectrum-band ${band.alternate ? "is-alternate" : ""}`.trim(),
    });
    group.appendChild(rect);
  }
  svg.appendChild(group);
}

function renderDensityCells(svg: SVGSVGElement, geometry: DispersionPlaneGeometry): void {
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-density-cells");
  group.setAttribute("role", "grid");
  for (const cell of geometry.cells) {
    const rect = createSvgElement("rect");
    setAttrs(rect, {
      x: cell.x,
      y: cell.y,
      width: cell.width,
      height: cell.height,
      rx: 0,
      class: `cw-plot-density-cell ${cell.count > 0 ? "" : "is-zero"}`.trim(),
      "data-grid-column": cell.column,
      "data-grid-row": cell.row,
      style: `fill: ${cell.fill}; opacity: ${cell.opacity};`,
    });
    group.appendChild(rect);
  }
  svg.appendChild(group);
}

function renderPlaneMarginals(svg: SVGSVGElement, geometry: DispersionPlaneGeometry): void {
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-plane-marginals");
  for (const [marginals, axis] of [
    [geometry.frequencyMarginal, "frequency"],
    [geometry.dpMarginal, "dp"],
  ] as const) {
    for (const marginal of marginals) {
      const rect = createSvgElement("rect");
      setAttrs(rect, {
        x: marginal.x,
        y: marginal.y,
        width: marginal.width,
        height: marginal.height,
        rx: 0,
        class: `cw-plot-plane-marginal is-${axis}`,
      });
      group.appendChild(rect);
    }
  }
  svg.appendChild(group);
}

function renderPlaneDensityLegend(svg: SVGSVGElement, geometry: DispersionPlaneGeometry): void {
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-density-legend");
  group.dataset.layoutFixed = "true";
  const x = geometry.box.margin.left;
  const y = 24;
  const stepWidth = 16;
  for (let index = 0; index < DENSITY_RAMP_STEPS; index += 1) {
    const rect = createSvgElement("rect");
    setAttrs(rect, { x: x + index * stepWidth, y, width: stepWidth, height: 10, rx: 0, class: `cw-plot-density-legend-step is-step-${index}` });
    group.appendChild(rect);
  }
  const label = createSvgElement("text");
  setAttrs(label, { x, y: y - 8, class: "cw-plot-legend-label" });
  label.textContent = `Types per cell · ${geometry.densityLegend.mode === "log" ? "logarithmic" : "linear"} colour scale`;
  const minimum = createSvgElement("text");
  setAttrs(minimum, { x, y: y + 23, class: "cw-plot-density-legend-bound", "text-anchor": "start" });
  minimum.textContent = String(geometry.densityLegend.minimum);
  const maximum = createSvgElement("text");
  setAttrs(maximum, { x: x + stepWidth * DENSITY_RAMP_STEPS, y: y + 23, class: "cw-plot-density-legend-bound", "text-anchor": "end" });
  maximum.textContent = String(geometry.densityLegend.maximum);
  group.append(label, minimum, maximum);
  svg.appendChild(group);
}

function renderPlaneWitnesses(svg: SVGSVGElement, geometry: DispersionPlaneGeometry): void {
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-plane-witnesses");
  geometry.witnesses.forEach((witness, index) => {
    const mark = createPointShapeElement(
      "circle",
      witness.x,
      witness.y,
      0.7,
      "cw-plot-plane-witness",
    );
    setAttrs(mark, {
      "aria-label": witness.ariaLabel,
      "data-point-shape": "circle",
      "data-witness-kind": witness.datum.kind,
      style: `--cw-plot-stagger: ${Math.min(index, 30) * 18}ms;`,
    });
    group.appendChild(mark);
  });
  svg.appendChild(group);
}

function renderBars(svg: SVGSVGElement, bars: Array<PlotBarGeometry>, baseClass: string): void {
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-bars");
  bars.forEach((bar, index) => {
    const rect = createSvgElement("rect");
    setAttrs(rect, {
      x: bar.x,
      y: bar.y,
      width: bar.width,
      height: bar.height,
      rx: 2,
      class: baseClass,
      "aria-label": bar.title,
      style: `--cw-plot-stagger: ${Math.min(index, 30) * 14}ms;`,
    });
    group.appendChild(rect);
  });
  svg.appendChild(group);
}

function renderLabels(svg: SVGSVGElement, labels: PlotLabelGeometry[]): void {
  for (const label of labels) {
    if (label.leader) renderLine(svg, label.leader);
    const text = createSvgElement("text");
    setAttrs(text, {
      x: label.x,
      y: label.y,
      class: [
        "cw-plot-label",
        label.className ?? "",
        label.priority !== undefined && label.priority <= 20 ? "is-narrow-optional" : "",
      ].filter(Boolean).join(" "),
      "text-anchor": label.anchor,
    });
    const lines = labelTextLines(label);
    if (lines.length === 1) {
      text.textContent = lines[0] ?? "";
    } else {
      lines.forEach((line, index) => {
        const tspan = createSvgElement("tspan");
        setAttrs(tspan, {
          x: label.x,
          y: label.y + index * labelLineHeight(label),
        });
        tspan.textContent = line;
        text.appendChild(tspan);
      });
    }
    svg.appendChild(text);
  }
}

function renderFittedRange(svg: SVGSVGElement, range: PlotFittedRangeGeometry): void {
  const group = createSvgElement("g");
  group.setAttribute("class", "cw-plot-fitted-range");
  const band = createSvgElement("rect");
  setAttrs(band, {
    x: range.x1,
    y: range.y,
    width: Math.max(0, range.x2 - range.x1),
    height: range.height,
    class: "cw-plot-fitted-range-band",
  });
  group.appendChild(band);
  for (const x of [range.x1, range.x2]) {
    const element = createSvgElement("line");
    setAttrs(element, {
      x1: x,
      y1: range.y,
      x2: x,
      y2: range.y + range.height,
      class: "cw-plot-fitted-range-boundary",
    });
    group.appendChild(element);
  }
  const label = createSvgElement("text");
  setAttrs(label, {
    x: range.labelX,
    y: range.labelY,
    class: "cw-plot-fitted-range-label",
    "text-anchor": "start",
  });
  label.textContent = range.label;
  group.appendChild(label);
  svg.appendChild(group);
}

function renderLine(svg: SVGSVGElement, line: PlotLineGeometry): void {
  const element = createSvgElement("line");
  setAttrs(element, {
    x1: line.x1,
    y1: line.y1,
    x2: line.x2,
    y2: line.y2,
    class: line.className,
  });
  svg.appendChild(element);
}

function renderRect(
  svg: SVGSVGElement,
  rect: { x: number; y: number; width: number; height: number; className: string },
): void {
  const element = createSvgElement("rect");
  setAttrs(element, {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    class: rect.className,
  });
  svg.appendChild(element);
}

function createSvgElement<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS(SVG_NS, tag);
}

function setAttrs(
  element: Element,
  attrs: Record<string, string | number | boolean | null | undefined>,
): void {
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null) continue;
    element.setAttribute(key, String(value));
  }
}
