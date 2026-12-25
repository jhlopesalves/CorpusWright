/** Draw the figures from bounded answers of the core. The axes and labels are shared by both hosts. */
import type { NgramsPlacesResult } from "../../../generated/NgramsPlacesResult";
import type { NgramsSummaryResult } from "../../../generated/NgramsSummaryResult";
import type { NgramsTimeResult } from "../../../generated/NgramsTimeResult";
import { html, svg } from "../corpus/markup";

export const number = (value: number): string => value.toLocaleString("en-GB");
export const rate = (value: number): string => value >= 100 ? number(Math.round(value))
  : value >= 10 ? value.toFixed(0) : value ? value.toFixed(1) : "0";
export const percent = (value: number): string => (100 * value).toFixed(value > 0 && value < 0.1 ? 1 : 0) + "%";
export const colour = (index: number): string => `var(--cw-corpus-ngrams-${index})`;
const valueText = (value: number, asRate: boolean): string => asRate ? rate(value) : percent(value);
const safeWidth = (width: number): number => Math.max(290, width);
function tickStep(maximum: number): number {
  const rough = maximum / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const multiplier = [1, 2, 5, 10].find(value => value * magnitude >= rough) ?? 10;
  return multiplier * magnitude;
}

function figure(label: string, width: number, height: number, marks: SVGElement[]): SVGSVGElement {
  return svg("svg", {
    class: "ngrams-figure", role: "img", "aria-label": label,
    viewBox: `0 0 ${width} ${height}`, width, height,
  }, svg("title", {}, label), ...marks);
}

export function frequency(summary: NgramsSummaryResult, width: number, asRate: boolean): SVGSVGElement {
  width = safeWidth(width);
  const queries = summary.queries;
  const rows = [{ name: summary.multiCorpus ? "All corpora" : "Whole corpus",
    tokens: 0, queries: queries.map(q => q.stats) }, ...summary.rows];
  const left = width < 560 ? 104 : 176, right = 65;
  const band = Math.max(34, 17 * queries.length + 16);
  const height = rows.length * band + 28;
  const estimate = (q: typeof queries[number]["stats"]): number => asRate ? q.ratePerMillion : q.baseTexts ? q.texts / q.baseTexts : 0;
  const high = (q: typeof queries[number]["stats"]): number => asRate ? q.highPerMillion ?? estimate(q) : estimate(q);
  const max = Math.max(1e-9, ...rows.flatMap(r => r.queries.map((q,i)=>queries[i].requiresAnnotation||queries[i].invalidReason||queries[i].noMatchingSubcorpus?0:high(q))));
  const x = (v: number): number => left + v / max * (width - left - right);
  const marks: SVGElement[] = [];
  const step = tickStep(max);
  for (let v = 0; v <= max * 1.000001; v += step) {
    marks.push(svg("line", { class: "ngrams-grid", x1: x(v), x2: x(v), y1: 0, y2: height - 24 }),
      svg("text", { class: "ngrams-axis", x: x(v), y: height - 5, "text-anchor": "middle" }, valueText(v, asRate)));
  }
  rows.forEach((row, j) => {
    const top = j * band;
    if (j) marks.push(svg("line", { class: "ngrams-grid", x1: 0, x2: width, y1: top, y2: top }));
    marks.push(svg("text", { x: 0, y: top + band / 2 + 5, class: "ngrams-label" },
      svg("title", {}, row.name), row.name.length > (width < 560 ? 13 : 24) ? row.name.slice(0, width < 560 ? 12 : 23) + "…" : row.name));
    row.queries.forEach((q, i) => {
      if (!q.baseTexts || queries[i].requiresAnnotation || queries[i].invalidReason) return;
      const y = top + band / 2 + (i - (queries.length - 1) / 2) * 17;
      const low = asRate ? q.lowPerMillion ?? estimate(q) : 0;
      const group = svg("g", {}, svg("title", {},
        `${queries[i].text}, ${row.name}: ${number(q.count)} occurrences in ${number(q.texts)} texts, ${rate(q.ratePerMillion)} per million`));
      if (!asRate || q.lowPerMillion !== null) group.append(svg("line", {
        x1: x(low), x2: x(high(q)), y1: y, y2: y, style: `stroke:${colour(i)}`,
        "stroke-width": asRate ? 5 : 2.5, opacity: 0.42, "stroke-linecap": "round",
      }));
      group.append(svg("circle", { cx: x(estimate(q)), cy: y, r: j ? 4.5 : 6, style: `fill:${colour(i)}` }),
        svg("text", { class: "ngrams-axis", x: x(high(q)) + 8, y: y + 4 }, valueText(estimate(q), asRate)));
      marks.push(group);
    });
  });
  return figure("Frequency of each phrase in each part of the corpus", width, height, marks);
}

export function dispersion(summary: NgramsSummaryResult, places: NgramsPlacesResult, width: number): SVGSVGElement {
  width = safeWidth(width);
  const band = 78;
  const marks: SVGElement[] = [];
  places.series.forEach((series, i) => {
    const q = summary.queries[i];
    const y = i * band;
    if(q.requiresAnnotation||q.invalidReason||q.noMatchingSubcorpus){
      marks.push(svg("text",{x:0,y:y+18,style:`fill:${colour(i)}`,class:"ngrams-serif"},q.text));return;
    }
    marks.push(svg("text", { x: 0, y: y + 18, style: `fill:${colour(i)}`, class: "ngrams-serif" }, q.text),
      svg("text", { x: width, y: y + 18, "text-anchor": "end", class: "ngrams-axis" },
        `${number(q.stats.count)}${q.stats.dp === null ? "" : `, DP ${q.stats.dp.toFixed(2)}`}`),
      svg("rect", { x: 0, y: y + 27, width, height: 43, class: "ngrams-wash" }));
    series.forEach((count, bin) => {
      if (count) marks.push(svg("rect", { x: bin * width / places.bins, y: y + 27,
        width: Math.max(1, width / places.bins), height: 43, style: `fill:${colour(i)}`, opacity: Math.min(1, 0.45 + 0.12 * count) }));
    });
    places.parts.forEach(part => marks.push(svg("line", { x1: part.from * width, x2: part.from * width,
      y1: y + 27, y2: y + 70, class: "ngrams-divide", "stroke-width": 3 })));
  });
  places.parts.forEach(part => {
    const max = Math.floor((part.to - part.from) * width / 7);
    marks.push(svg("text", { x: part.from * width + 2, y: places.series.length * band + 12,
      class: "ngrams-axis" }, svg("title", {}, part.name),
      max <= 1 ? "" : part.name.length > max ? part.name.slice(0, max - 1) + "…" : part.name));
  });
  return figure("Places of each phrase in the corpus", width, places.series.length * band + 28, marks);
}

export function time(summary: NgramsSummaryResult, data: NgramsTimeResult, width: number, smoothing: number): SVGSVGElement {
  width = safeWidth(width);
  const height = 380, left = 44, right = 20, bottom = height - 55;
  const { bins } = data;
  const series = summary.queries.map((query, i) => bins.map((bin, j) => {
    if(query.requiresAnnotation||query.invalidReason||query.noMatchingSubcorpus||bin.baseTokens[i] < 1500) return null;
    let count = 0, tokens = 0;
    for (const neighbour of bins.slice(Math.max(0, j - smoothing), j + smoothing + 1)) {
      count += neighbour.counts[i]; tokens += neighbour.baseTokens[i];
    }
    return tokens ? count / tokens * 1e6 : null;
  }));
  const maximum = Math.max(1, ...series.flatMap(each => each.filter((v): v is number => v !== null)));
  const x = (j: number): number => left + j / Math.max(1, bins.length - 1) * (width - left - right);
  const y = (v: number): number => bottom * (1 - v / maximum) + 10;
  const marks: SVGElement[] = [];
  const step = tickStep(maximum);
  for (let v = 0; v <= maximum * 1.000001; v += step) {
    marks.push(svg("line", { class: "ngrams-grid", x1: left, x2: width - right, y1: y(v), y2: y(v) }),
      svg("text", { class: "ngrams-axis", x: left - 7, y: y(v) + 4, "text-anchor": "end" }, rate(v)));
  }
  const tokens = Math.max(1, ...bins.map(bin => bin.tokens));
  const every = Math.max(1, Math.ceil(bins.length / (width < 560 ? 5 : 12)));
  bins.forEach((bin, j) => {
    const h = bin.tokens / tokens * 20;
    marks.push(svg("rect", { class: "ngrams-token-bar", x: x(j) - 3, y: bottom + 38 - h, width: 6, height: h },
      svg("title", {}, `${number(bin.tokens)} tokens`)));
    if (j % every === 0) marks.push(svg("text", { class: "ngrams-axis", x: x(j), y: height - 4, "text-anchor": "middle" }, String(bin.year)));
  });
  series.forEach((values, i) => {
    const path = values.map((v, j) => v === null ? "" : `${j && values[j - 1] !== null ? "L" : "M"}${x(j)} ${y(v)}`).join(" ");
    marks.push(svg("path", { d: path, style: `stroke:${colour(i)}`, "stroke-width": 2.6, fill: "none" }));
    values.forEach((v, j) => {
      if (v !== null) marks.push(svg("circle", { cx: x(j), cy: y(v), r: 3.8, style: `fill:${colour(i)}` },
        svg("title", {}, `${summary.queries[i].text}, ${bins[j].year}: ${rate(v)} per million`)));
    });
  });
  return figure("Frequency of each phrase over time", width, height, marks);
}

/** A compact bar whose text remains accessible outside the bar. */
export function bar(value: number, maximum: number, index: number): HTMLElement {
  return html("i", { "aria-hidden": "true", class: "ngrams-bar",
    style: `width:${Math.max(0, value) / Math.max(1e-9, maximum) * 74}%;background:${colour(index)}` });
}
