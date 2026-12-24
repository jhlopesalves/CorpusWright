import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const figures = readFileSync(new URL("../src/plots/figure.ts", import.meta.url), "utf8");
const shell = readFileSync(new URL("../src/features/analyse/workbench/shell.ts", import.meta.url), "utf8");

assert(figures.includes("titleBlock.append(title, subtitle, stats);"));
assert.match(figures, /document\.createElement\("figure"\)/);
assert(!figures.includes("renderSparklineGlyph"), "expanded figure headers must not include decorative sparklines");

assert(!shell.includes("Dispersion roster"));

assert(figures.includes("const exportedSvg = svg.cloneNode(true) as SVGSVGElement;"));
assert(figures.includes("decorateFigureSvg(exportedSvg, options);"));
const createStart = figures.indexOf("export function createOverviewFigure(");
const createEnd = figures.indexOf("export function overviewFigureSvgString", createStart);
assert(createStart >= 0 && createEnd > createStart);
assert(!figures.slice(createStart, createEnd).includes("decorateFigureSvg"), "the mounted SVG must remain geometry-only");
