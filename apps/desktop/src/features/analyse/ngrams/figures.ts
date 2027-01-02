/** Draw the figures from bounded answers of the core. The axes and labels are shared by both hosts. */
import type { NgramsPlacesResult } from "../../../generated/NgramsPlacesResult";
import type { NgramsSummaryResult } from "../../../generated/NgramsSummaryResult";
import type { NgramsTimeResult } from "../../../generated/NgramsTimeResult";
import { dpPair } from "../corpus/format";
import { html, svg } from "../corpus/markup";
import { rateName, type RateChoice } from "../words/names";

/** What the figure of Frequency measures. A rate takes the place of the occurrences only when it is chosen. */
export interface Measure { of: "occurrences" | "range"; per: RateChoice }

export const number = (value: number): string => value.toLocaleString("en-GB");
export const rate = (value: number): string => value >= 100 ? number(Math.round(value))
  : value >= 10 ? value.toFixed(0) : value ? value.toFixed(1) : "0";
/** A rate per million in the chosen base, with its name. */
export const rateText = (perMillion: number, per: RateChoice): string =>
  per === "none" ? "" : `${rate(perMillion * Number(per) / 1e6)} ${rateName(per)}`;
/** A number of occurrences that is not a count, as those expected. */
export const amount = (value: number): string => value < 10 ? value.toFixed(1) : number(Math.round(value));
export const percent = (value: number): string => (100 * value).toFixed(value > 0 && value < 0.1 ? 1 : 0) + "%";
export const colour = (index: number): string => `var(--cw-corpus-ngrams-${index})`;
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

export function frequency(summary: NgramsSummaryResult, width: number, { of, per }: Measure): SVGSVGElement {
  width = safeWidth(width);
  const queries = summary.queries;
  type Point = typeof queries[number]["stats"];
  const counts = of === "occurrences" && per === "none";
  const readable = (i: number): boolean => !queries[i].requiresAnnotation && !queries[i].invalidReason && !queries[i].noMatchingSubcorpus;
  const whole = { name: summary.multiCorpus ? "All corpora" : "Whole corpus", tokens: 0, queries: queries.map(q => q.stats) };
  const small = width < 560;
  // The names, then a column with the number of each point, then the plot.
  const digits = Math.max(...[whole, ...summary.rows].flatMap(row => row.queries.map(q =>
    (of === "range" ? `${number(q.texts)} of ${number(q.baseTexts)}` : number(q.count)).length)));
  const names = small ? 100 : 170, left = names + 22 + digits * 7.6, right = counts || of === "range" ? 22 : 64;
  const band = Math.max(34, 17 * queries.length + 16);
  /** From a rate per million to what the axis shows. */
  const scaled = (q: Point, perMillion: number): number =>
    counts ? q.ratePerMillion ? q.count * perMillion / q.ratePerMillion : 0 : perMillion * Number(per) / 1e6;
  const estimate = (q: Point): number => of === "range" ? q.baseTexts ? q.texts / q.baseTexts : 0
    : counts ? q.count : scaled(q, q.ratePerMillion);
  const low = (q: Point): number => of === "range" ? 0 : q.lowPerMillion === null ? estimate(q) : scaled(q, q.lowPerMillion);
  const high = (q: Point): number => of === "range" || q.highPerMillion === null ? estimate(q) : scaled(q, q.highPerMillion);
  /** The occurrences that a part would have if the phrase were spread evenly over the tokens. */
  const expected = (q: Point, i: number): number => queries[i].stats.baseTokens
    ? queries[i].stats.count * q.baseTokens / queries[i].stats.baseTokens : 0;
  const axisText = (value: number): string => of === "range" ? percent(value) : counts ? number(Math.round(value)) : rate(value);
  const pointText = (q: Point): string => of === "range" ? `${number(q.texts)} of ${number(q.baseTexts)}` : number(q.count);
  const marks: SVGElement[] = [];
  let top = 0;
  // Occurrences of the whole and of its parts are on different scales, because the whole is their sum.
  const panels = counts && summary.rows.length ? [[whole], summary.rows] : [[whole, ...summary.rows]];
  panels.forEach((rows, panel) => {
    const parts = panel > 0;
    const max = Math.max(1e-9, ...rows.flatMap(row => row.queries.flatMap((q, i) =>
      readable(i) && q.baseTexts ? [high(q), parts ? expected(q, i) : 0] : [])));
    const x = (value: number): number => left + value / max * (width - left - right);
    const end = top + rows.length * band;
    const step = counts ? Math.max(1, tickStep(max)) : tickStep(max);
    for (let value = 0; value <= max * 1.000001; value += step) {
      marks.push(svg("line", { class: "ngrams-grid", x1: x(value), x2: x(value), y1: top, y2: end + 4 }),
        svg("text", { class: "ngrams-axis", x: x(value), y: end + 23, "text-anchor": "middle" }, axisText(value)));
    }
    rows.forEach((row, j) => {
      const from = top + j * band;
      const first = panel === 0 && j === 0;
      if (j) marks.push(svg("line", { class: "ngrams-grid", x1: 0, x2: width, y1: from, y2: from }));
      marks.push(svg("text", { x: 0, y: from + band / 2 + 5, class: "ngrams-label" },
        svg("title", {}, row.name), row.name.length > (small ? 13 : 24) ? row.name.slice(0, small ? 12 : 23) + "…" : row.name));
      row.queries.forEach((q, i) => {
        if (!q.baseTexts || !readable(i)) return;
        const y = from + band / 2 + (i - (queries.length - 1) / 2) * 17;
        const share = expected(q, i);
        const group = svg("g", {}, svg("title", {}, `${queries[i].text}, ${row.name}: ${number(q.count)} occurrences in ${number(q.texts)} of ${number(q.baseTexts)} texts, ${number(q.baseTokens)} tokens${
          first ? "" : `, ${amount(share)} expected`}${per === "none" ? "" : `, ${rateText(q.ratePerMillion, per)}`}`));
        if (of === "range" || q.lowPerMillion !== null) group.append(svg("line", {
          x1: x(low(q)), x2: x(high(q)), y1: y, y2: y, style: `stroke:${colour(i)}`,
          "stroke-width": of === "range" ? 2.5 : 5, opacity: 0.42, "stroke-linecap": "round",
        }));
        if (parts) group.append(svg("line", { class: "ngrams-expected", x1: x(share), x2: x(share), y1: y - 8, y2: y + 8 }));
        group.append(svg("circle", { cx: x(estimate(q)), cy: y, r: first ? 6 : 4.5, style: `fill:${colour(i)}` }),
          svg("text", { class: "ngrams-number", x: left - 16, y: y + 4, "text-anchor": "end", style: `fill:${colour(i)}` }, pointText(q)));
        if (of === "occurrences" && !counts) group.append(svg("text", { class: "ngrams-axis", x: x(high(q)) + 8, y: y + 4 }, rate(estimate(q))));
        marks.push(group);
      });
    });
    top = end + 42;
  });
  return figure("Frequency of each phrase", width, top - 14, marks);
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
        `${number(q.stats.count)}${q.stats.dp === null ? "" : `, DP ${dpPair(q.stats.dp,q.stats.randomDp)}`}`),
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

/** The values plotted for each phrase and period, also used in result exports. */
type Place = { value: number; low: number; high: number; expected: number | null; interval: boolean };
export function timeValues(summary: NgramsSummaryResult, data: NgramsTimeResult, smoothing: number, per: RateChoice): Array<Array<Place|null>> {
  const counts=per==="none", {bins}=data;
  return summary.queries.map((query, i): Array<Place | null> => {
    const occurrences = bins.reduce((sum, bin) => sum + bin.counts[i], 0);
    const all = bins.reduce((sum, bin) => sum + bin.baseTokens[i], 0);
    return bins.map((bin, j) => {
      if (query.requiresAnnotation || query.invalidReason || query.noMatchingSubcorpus || !bin.baseTokens[i]) return null;
      const factor = bin.intervalFactors[i];
      if (counts) {
        const value = bin.counts[i];
        return { value, low: value / (factor ?? 1), high: value * (factor ?? 1), expected: occurrences * bin.baseTokens[i] / all, interval: factor !== null };
      }
      if (bin.baseTokens[i] < 1500) return null;
      let count = 0, tokens = 0;
      for (const neighbour of bins.slice(Math.max(0, j - smoothing), j + smoothing + 1)) {
        count += neighbour.counts[i]; tokens += neighbour.baseTokens[i];
      }
      const value = count / tokens * Number(per);
      const interval = smoothing === 0 && factor !== null;
      return { value, low: interval ? value / factor! : value, high: interval ? value * factor! : value, expected: null, interval };
    });
  });
}

/** Each period with its occurrences and their interval, or with its rate when one is chosen. */
export function time(summary: NgramsSummaryResult, data: NgramsTimeResult, width: number, smoothing: number, per: RateChoice): SVGSVGElement {
  width = safeWidth(width);
  const counts = per === "none";
  const height = 380, left = 48, right = 20, bottom = height - 55;
  const { bins } = data;
  const series = timeValues(summary,data,smoothing,per);
  const places = series.flatMap(each => each.filter((place): place is Place => place !== null));
  // An interval from two or three texts can be very long. It is cut at the edge, and its ends are given in the text.
  const maximum = Math.max(1, ...places.flatMap(({ value, expected }) => [value, expected ?? 0])) * 1.25;
  const x = (j: number): number => left + j / Math.max(1, bins.length - 1) * (width - left - right);
  const y = (v: number): number => bottom * (1 - Math.min(v, maximum) / maximum) + 10;
  const marks: SVGElement[] = [];
  const step = counts ? Math.max(1, tickStep(maximum)) : tickStep(maximum);
  for (let v = 0; v <= maximum * 1.000001; v += step) {
    marks.push(svg("line", { class: "ngrams-grid", x1: left, x2: width - right, y1: y(v), y2: y(v) }),
      svg("text", { class: "ngrams-axis", x: left - 7, y: y(v) + 4, "text-anchor": "end" }, counts ? number(v) : rate(v)));
  }
  const tokens = Math.max(1, ...bins.map(bin => bin.tokens));
  const every = Math.max(1, Math.ceil(bins.length / (width < 560 ? 5 : 12)));
  bins.forEach((bin, j) => {
    const h = bin.tokens / tokens * 20;
    marks.push(svg("rect", { class: "ngrams-token-bar", x: x(j) - 3, y: bottom + 38 - h, width: 6, height: h },
      svg("title", {}, `${number(bin.tokens)} tokens`)));
    if (j % every === 0) marks.push(svg("text", { class: "ngrams-axis", x: x(j), y: height - 4, "text-anchor": "middle" }, String(bin.year)));
  });
  const path = (values: Array<number | null>): string => values.map((v, j) =>
    v === null ? "" : `${j && values[j - 1] !== null ? "L" : "M"}${x(j)} ${y(v)}`).join(" ");
  series.forEach((values, i) => {
    if (counts) marks.push(svg("path", { class: "ngrams-even", d: path(values.map(place => place?.expected ?? null)), style: `stroke:${colour(i)}` }));
    // Several phrases stand side by side in a period, so that no interval hides another.
    const beside = (i - (series.length - 1) / 2) * 5;
    values.forEach((place, j) => {
      if (place?.interval) marks.push(svg("line", { x1: x(j) + beside, x2: x(j) + beside, y1: y(place.low), y2: y(place.high),
        style: `stroke:${colour(i)}`, "stroke-width": 3, opacity: 0.34, "stroke-linecap": "round" }));
    });
    marks.push(svg("path", { d: path(values.map(place => place?.value ?? null)), transform: `translate(${beside} 0)`,
      style: `stroke:${colour(i)}`, "stroke-width": counts ? 1.4 : 2.6, fill: "none" }));
    values.forEach((place, j) => {
      if (!place) return;
      const bin = bins[j];
      const ends = place.interval ? `, 95% interval ${counts ? amount(place.low) : rate(place.low)} to ${counts ? amount(place.high) : rate(place.high)}` : "";
      marks.push(svg("circle", { cx: x(j) + beside, cy: y(place.value), r: 3.8, style: `fill:${colour(i)}` },
        svg("title", {}, `${summary.queries[i].text}, ${bin.year}: ${number(bin.counts[i])} occurrences in ${number(bin.texts[i])} of ${number(bin.baseTexts[i])} texts, ${number(bin.baseTokens[i])} tokens${
          place.expected === null ? `, ${rate(place.value)} ${rateName(per as Exclude<RateChoice, "none">)}` : `, ${amount(place.expected)} expected`}${ends}`)));
    });
  });
  return figure("Frequency of each phrase over time", width, height, marks);
}

/** A compact bar whose text remains accessible outside the bar. */
export function bar(value: number, maximum: number, index: number): HTMLElement {
  return html("i", { "aria-hidden": "true", class: "ngrams-bar",
    style: `width:${Math.max(0, value) / Math.max(1e-9, maximum) * 74}%;background:${colour(index)}` });
}
