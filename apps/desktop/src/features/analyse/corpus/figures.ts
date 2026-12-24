/**
 * The ten figures of the corpus profile.
 *
 * Each function draws the answer it is given at a width, and returns the marks with the points that
 * carry information. Counts, shares and percentiles are those of the core.
 */
import type {
  CorpusOverview,
  CorpusProfile,
  OverviewDistributionResult,
} from "../ipc";
import { dot, drawFrame, decadeTicks, evenTicks, path, text, type Frame } from "./axes";
import { predictedTypes, textsHoldingHalf, type LorenzPoint } from "./derived";
import { counted, percent, texts, whole } from "./format";
import { svg } from "./markup";
import { stepAlong, type PlotPoint } from "./points";

/** The values between two edges of a histogram, as its bar and its table both name them. */
export interface Interval {
  lower: number;
  upper: number;
  /**
   * The first and last bars hold the shortest and longest texts, whose own values can lie a rounding
   * error outside the edge that was computed from them.
   */
  first: boolean;
  last: boolean;
  label: string;
}

export interface FigurePoint extends PlotPoint {
  interval?: Interval;
  /** The curve that the point belongs to, in a figure with more than one. */
  curve?: string;
}

export interface Drawing {
  width: number;
  height: number;
  marks: SVGElement[];
  points: FigurePoint[];
}

export interface DrawSize {
  width: number;
  /** Text size in relation to the default size. */
  scale: number;
}

export type LengthView = "histogram" | "cumulative" | "qq";

const QUARTERS = [0, 0.25, 0.5, 0.75, 1];
const wholePercent = (value: number): string => percent(value, 0);
const drawing = (frame: Pick<Frame, "width" | "height">, marks: SVGElement[], points: FigurePoint[]): Drawing =>
  ({ width: frame.width, height: frame.height, marks, points });

interface Bar extends Interval {
  count: number;
}

function drawBars(frame: Frame, bars: Bar[], chosen: Interval | null): SVGGElement {
  return svg("g", { class: chosen ? "corpus-ink has-chosen" : "corpus-ink" }, ...bars.map((bar) => {
    // Texts of one single length make an interval without a width.
    const single = bar.lower === bar.upper ? 7 : 0;
    const left = frame.x(bar.lower) - single;
    const top = frame.y(bar.count);
    return svg("rect", {
      class: chosen?.lower === bar.lower && chosen.upper === bar.upper ? "is-chosen" : null,
      x: left + 0.75,
      y: top,
      width: Math.max(1, frame.x(bar.upper) + single - left - 1.5),
      height: Math.max(0, frame.floor - top),
    });
  }));
}

function drawMedian(frame: Frame, value: number, label: string): SVGElement[] {
  const x = frame.x(value);
  const right = x > frame.width * 0.62;
  return [
    svg("line", { class: "corpus-median", x1: x, x2: x, y1: frame.top - 6, y2: frame.floor }),
    text(x + (right ? -8 : 8), frame.top + 6, label, right ? "end" : "start", "say"),
  ];
}

const barPoints = (frame: Frame, bars: Bar[]): FigurePoint[] => bars.map((bar) => ({
  x: (frame.x(bar.lower) + frame.x(bar.upper)) / 2,
  y: frame.y(bar.count),
  lines: [bar.label, texts(bar.count)],
  interval: { lower: bar.lower, upper: bar.upper, first: bar.first, last: bar.last, label: bar.label },
}));

/* Text length */

export function drawLengths(
  distribution: OverviewDistributionResult,
  view: LengthView,
  size: DrawSize,
  chosen: Interval | null,
): Drawing {
  const minimum = distribution.minimum ?? 1;
  const maximum = distribution.maximum ?? 1;
  if (view === "qq") return drawLengthQuantiles(distribution, size);
  const axis = {
    logarithmic: true,
    minimum: minimum / 1.06,
    maximum: maximum * 1.06,
    ticks: decadeTicks(minimum, maximum, maximum / minimum < 4000),
    name: "Text length in tokens, logarithmic scale",
  };
  if (view === "cumulative") return drawLengthsCumulative(distribution, size, axis);

  const last = distribution.histogramBins.length - 1;
  const bars = distribution.histogramBins.map((bin, index): Bar => ({
    lower: bin.lowerBound,
    upper: bin.upperBound,
    first: index === 0,
    last: index === last,
    count: bin.count,
    label: `${whole(bin.lowerBound)} to ${whole(bin.upperBound)} tokens`,
  }));
  const highest = Math.max(...bars.map((bar) => bar.count));
  const frame = drawFrame(size.width, size.scale, axis, {
    minimum: 0, maximum: highest * 1.06, ticks: evenTicks(highest, 5).filter(Number.isInteger), name: "Texts",
  });
  const median = distribution.median ?? minimum;
  return drawing(
    frame,
    [...frame.marks, drawBars(frame, bars, chosen), ...drawMedian(frame, median, `Median ${whole(median)}`)],
    barPoints(frame, bars),
  );
}

function drawLengthsCumulative(
  distribution: OverviewDistributionResult,
  size: DrawSize,
  axis: Parameters<typeof drawFrame>[2],
): Drawing {
  const frame = drawFrame(size.width, size.scale, axis, {
    minimum: 0, maximum: 1, ticks: QUARTERS, show: wholePercent, name: "Texts of this length or shorter",
  });
  let before = 0;
  const steps = distribution.ecdfPoints.flatMap((point): Array<[number, number]> => {
    const x = frame.x(point.value);
    const step: Array<[number, number]> = [[x, frame.y(before)], [x, frame.y(point.cumulativeShare)]];
    before = point.cumulativeShare;
    return step;
  });
  const quartiles = [
    [distribution.firstQuartile, 0.25],
    [distribution.median, 0.5],
    [distribution.thirdQuartile, 0.75],
  ] as const;
  return drawing(
    frame,
    [
      ...frame.marks,
      path(steps, "curve"),
      ...quartiles.flatMap(([value, share]) => value === null ? [] : [
        dot(frame.x(value), frame.y(share), 4.5),
        text(frame.x(value) + 11, frame.y(share) + 17, whole(value), "start", "say"),
      ]),
    ],
    distribution.ecdfPoints.map((point) => ({
      x: frame.x(point.value),
      y: frame.y(point.cumulativeShare),
      lines: [`${percent(point.cumulativeShare)} of texts have`, `${whole(point.value)} tokens or fewer`],
      spoken: `${percent(point.cumulativeShare)} of texts have ${whole(point.value)} tokens or fewer`,
    })),
  );
}

/** The core gives the observed values and the reference line as base-10 logarithms. */
function drawLengthQuantiles(distribution: OverviewDistributionResult, size: DrawSize): Drawing {
  const { qqPoints, qqLineIntercept: intercept, qqLineSlope: slope } = distribution;
  const reference = (quantile: number): number | null =>
    intercept === null || slope === null ? null : 10 ** (intercept + slope * quantile);
  const furthest = Math.max(1, ...qqPoints.map((point) => Math.abs(point.expectedQuantile)));
  const edge = Math.ceil(furthest * 2) / 2;
  const reach = [
    distribution.minimum, distribution.maximum, reference(-edge), reference(edge),
  ].filter((value): value is number => value !== null && value > 0);
  const lowest = Math.min(...reach) / 1.1;
  const highest = Math.max(...reach) * 1.1;
  const integers = Math.floor(edge);
  const frame = drawFrame(size.width, size.scale, {
    minimum: -edge,
    maximum: edge,
    ticks: Array.from({ length: 2 * integers + 1 }, (_, index) => index - integers),
    show: (value) => String(value).replace("-", "−"),
    name: "Quantiles of the normal distribution",
  }, {
    logarithmic: true,
    minimum: lowest,
    maximum: highest,
    ticks: decadeTicks(lowest, highest),
    name: "Text length in tokens, logarithmic scale",
  }, 64);
  const points = qqPoints.map((point): FigurePoint => ({
    x: frame.x(point.expectedQuantile),
    y: frame.y(10 ** point.observedValue),
    lines: [`${whole(10 ** point.observedValue)} tokens`, `quantile ${point.expectedQuantile.toFixed(2)}`],
  }));
  const [from, to, label] = [reference(-edge), reference(edge), reference(-edge * 0.42)];
  return drawing(frame, [
    ...frame.marks,
    ...(from !== null && to !== null
      ? [path([[frame.x(-edge), frame.y(from)], [frame.x(edge), frame.y(to)]], "fit")]
      : []),
    svg("g", { class: "corpus-ink is-soft" }, ...points.map((point) => svg("circle", { cx: point.x, cy: point.y, r: 2.6 }))),
    ...(label !== null
      ? [text(frame.x(-edge * 0.42) + 8, frame.y(label) + 24, "Log-normal reference", "start", "say is-fitted has-halo")]
      : []),
  ], points);
}

export function drawLorenz(curve: LorenzPoint[], lengths: readonly number[], size: DrawSize): Drawing {
  const axis = { minimum: 0, maximum: 1, ticks: QUARTERS, show: wholePercent };
  const frame = drawFrame(size.width, size.scale,
    { ...axis, name: "Texts, from shortest to longest" }, { ...axis, name: "Tokens" });
  const line: Array<[number, number]> = [
    [frame.x(0), frame.y(0)],
    ...curve.map((point): [number, number] => [frame.x(point.texts), frame.y(point.tokens)]),
  ];
  const half = curve.find((point) => point.tokens >= 0.5);
  const longest = textsHoldingHalf(lengths);
  return drawing(frame, [
    ...frame.marks,
    path(line, "area", true),
    path([[frame.x(0), frame.y(0)], [frame.x(1), frame.y(1)]], "fit"),
    path(line, "curve"),
    ...(half ? [
      dot(frame.x(half.texts), frame.y(half.tokens), 4.5),
      text(frame.x(half.texts) - 12, frame.y(half.tokens) + 4,
        `${counted(longest, "longest text", "longest texts")}: half of the tokens`, "end", "say has-halo"),
    ] : []),
    text(frame.x(0.27), frame.y(0.27) - 12, "Equal lengths", "end", "say is-fitted"),
  ], curve.map((point) => ({
    x: frame.x(point.texts),
    y: frame.y(point.tokens),
    lines: [`The shortest ${percent(point.texts)} of texts`, `account for ${percent(point.tokens)} of the tokens`],
    spoken: `The shortest ${percent(point.texts)} of texts account for ${percent(point.tokens)} of the tokens`,
  })));
}

/* Vocabulary */

const occurrences = (frequency: number): string => frequency === 1 ? "once" : `${whole(frequency)} times`;

export function drawSpectrum(spectrum: CorpusProfile["frequencySpectrum"], size: DrawSize): Drawing {
  const highest = spectrum[spectrum.length - 1].frequency;
  const most = Math.max(...spectrum.map((point) => point.typeCount));
  const frame = drawFrame(size.width, size.scale, {
    logarithmic: true, minimum: 0.85, maximum: highest * 1.3, ticks: decadeTicks(1, highest),
    name: "Frequency, logarithmic scale",
  }, {
    logarithmic: true, minimum: 0.8, maximum: most * 1.6, ticks: decadeTicks(1, most),
    name: "Types with that frequency, logarithmic scale",
  }, 64);
  const points = spectrum.map((point): FigurePoint => {
    const label = `${counted(point.typeCount, "type occurs", "types occur")} ${occurrences(point.frequency)}`;
    return { x: frame.x(point.frequency), y: frame.y(point.typeCount), lines: [label] };
  });
  const named = (frequency: number): string =>
    frequency === 1 ? "Once" : frequency === 2 ? "Twice" : `${whole(frequency)} times`;
  return drawing(frame, [
    ...frame.marks,
    svg("g", { class: "corpus-ink is-soft" },
      ...points.slice(2).map((point) => svg("circle", { cx: point.x, cy: point.y, r: 2.7 }))),
    ...spectrum.slice(0, 2).flatMap((point, index) => [
      dot(points[index].x, points[index].y, 5),
      text(points[index].x + 12, points[index].y + 4,
        `${named(point.frequency)}: ${counted(point.typeCount, "type", "types")}`, "start", "say"),
    ]),
  ], points);
}

/** The mean of all orders of the texts and the order of the files, which end at the same point. */
export function drawGrowth(
  growth: CorpusOverview["vocabularyGrowth"],
  logarithmic: boolean,
  showFit: boolean,
  size: DrawSize,
): Drawing {
  const last = growth.points[growth.points.length - 1];
  const predicted = (tokens: number): number | null => predictedTypes(growth, tokens);
  const most = Math.max(last.types, predicted(last.tokens) ?? 0);
  const frame = logarithmic
    ? drawFrame(size.width, size.scale, {
      logarithmic: true, minimum: 1, maximum: last.tokens * 1.4, ticks: decadeTicks(1, last.tokens),
      name: "Tokens, logarithmic scale",
    }, {
      logarithmic: true, minimum: 1, maximum: most * 1.5, ticks: decadeTicks(1, most),
      name: "Types, logarithmic scale",
    }, 64)
    : drawFrame(size.width, size.scale, {
      minimum: 0, maximum: last.tokens * 1.03, ticks: evenTicks(last.tokens, 5).filter(Number.isInteger), name: "Tokens",
    }, {
      minimum: 0, maximum: most * 1.06, ticks: evenTicks(most, 5).filter(Number.isInteger), name: "Types",
    }, 64);
  const mean = growth.meanPoints.map((point): FigurePoint => ({
    x: frame.x(point.tokens),
    y: frame.y(point.types),
    curve: "mean",
    lines: [
      "Mean of all orders",
      `${counted(Math.round(point.types), "type", "types")} in ${texts(point.documents)}`,
      counted(Math.round(point.tokens), "token", "tokens"),
    ],
  }));
  const files = growth.points.map((point): FigurePoint => {
    const types = `${counted(point.types, "type", "types")} in the first`;
    const tokens = counted(point.tokens, "token", "tokens");
    return {
      x: frame.x(point.tokens),
      y: frame.y(point.types),
      curve: "files",
      lines: ["Order of the files", types, tokens],
      spoken: `Order of the files, ${types} ${tokens}`,
    };
  });
  const along = (points: FigurePoint[]): Array<[number, number]> => points.map(({ x, y }) => [x, y]);
  return drawing(frame, [
    ...frame.marks,
    path(along(files), "curve is-thin"),
    // One text has one order, and its curve is a point.
    mean.length > 1 ? path(along(mean), "curve") : dot(mean[0].x, mean[0].y, 4),
    ...(showFit ? drawGrowthFit(frame, growth, logarithmic) : []),
  ], [...mean, ...files]);
}

/** The fitted curve, from the mean length of a text to the end of the corpus. */
function drawGrowthFit(frame: Frame, growth: CorpusOverview["vocabularyGrowth"], logarithmic: boolean): SVGElement[] {
  const { heapsBeta, rSquared, meanPoints } = growth;
  if (heapsBeta === null || rSquared === null) return [];
  const from = meanPoints[0].tokens;
  const to = meanPoints[meanPoints.length - 1].tokens;
  const at = (part: number): [number, number] => {
    const tokens = logarithmic ? from * (to / from) ** part : from + (to - from) * part;
    return [frame.x(tokens), frame.y(predictedTypes(growth, tokens)!)];
  };
  // The name goes under the curve, a little past its middle, where it stays inside the figure.
  const [start, end] = [frame.x(from), frame.x(to)];
  const x = Math.min(start + (end - start) * 0.6 + 8, frame.right - 145 * frame.scale);
  const [, y] = at(Math.max(0, (x - start) / (end - start)));
  return [
    path(Array.from({ length: 90 }, (_, index) => at(index / 89)), "fit"),
    text(x, y + 26 * frame.scale, `β = ${heapsBeta.toFixed(2)}, R² ${rSquared.toFixed(3)}`, "start", "say is-fitted has-halo"),
  ];
}

export function drawDiversity(
  spectrum: CorpusOverview["lexicalSpectrum"],
  size: DrawSize,
  chosen: Interval | null,
): Drawing {
  const { binWidth, counts } = spectrum.mattrDistribution!;
  const bars = counts.map((count, index): Bar => ({
    lower: index * binWidth,
    upper: (index + 1) * binWidth,
    first: index === 0,
    last: index === counts.length - 1,
    count,
    label: `MATTR ${(index * binWidth).toFixed(3)} to ${((index + 1) * binWidth).toFixed(3)}`,
  })).filter((bar) => bar.count > 0);
  const lowest = Math.floor(bars[0].lower * 20) / 20;
  const highest = Math.min(1, Math.ceil(bars[bars.length - 1].upper * 20) / 20);
  const most = Math.max(...bars.map((bar) => bar.count));
  const ticks: number[] = [];
  for (let value = lowest; value <= highest + 1e-9; value += 0.05) ticks.push(value);
  const frame = drawFrame(size.width, size.scale, {
    minimum: lowest, maximum: highest, ticks, show: (value) => value.toFixed(2),
    name: `MATTR, windows of ${whole(spectrum.mattrWindow)} tokens`,
  }, {
    minimum: 0, maximum: most * 1.06, ticks: evenTicks(most, 5).filter(Number.isInteger), name: "Texts",
  });
  return drawing(frame, [
    ...frame.marks,
    drawBars(frame, bars, chosen),
    ...(spectrum.mattrMedian === null
      ? [] : drawMedian(frame, spectrum.mattrMedian, `Median ${spectrum.mattrMedian.toFixed(2)}`)),
  ], barPoints(frame, bars));
}

/* Frequency */

type CurvePoint = CorpusProfile["coverageCurve"][number];

/** At each power of ten, the first point of the curve whose type is a word. */
function namedPoints(curve: CurvePoint[], types: number): CurvePoint[] {
  return [1, 10, 100, 1000, 10000]
    .filter((rank) => rank <= types * 0.7)
    .flatMap((rank) => curve.find((point) => point.rank >= rank && /\p{L}/u.test(point.token)) ?? []);
}

export function drawRanks(
  curve: CurvePoint[],
  fit: CorpusOverview["rankFrequency"],
  showFit: boolean,
  size: DrawSize,
): Drawing {
  const types = curve[curve.length - 1].rank;
  const highest = curve[0].frequency;
  const frame = drawFrame(size.width, size.scale, {
    logarithmic: true, minimum: 0.85, maximum: types * 1.25, ticks: decadeTicks(1, types),
    name: "Rank, logarithmic scale",
  }, {
    logarithmic: true, minimum: 0.75, maximum: highest * 1.9, ticks: decadeTicks(1, highest),
    name: "Frequency, logarithmic scale",
  }, 64);
  const points = curve.map((point): FigurePoint => ({
    x: frame.x(point.rank),
    y: frame.y(point.frequency),
    word: point.token,
    lines: [`Rank ${whole(point.rank)}`, counted(point.frequency, "occurrence", "occurrences")],
  }));
  return drawing(frame, [
    ...frame.marks,
    path(points.map((point) => [point.x, point.y]), "curve"),
    ...(showFit ? drawRankFit(frame, fit, highest) : []),
    ...namedPoints(curve, types).flatMap((point) => {
      const x = frame.x(point.rank);
      const y = frame.y(point.frequency);
      const room = frame.width - 6 - point.token.length * 8.6 * size.scale;
      return [dot(x, y, 4), text(Math.min(x + 10, room), y - 8, point.token, "start", "word has-halo")];
    }),
  ], points);
}

function drawRankFit(frame: Frame, fit: CorpusOverview["rankFrequency"], highest: number): SVGElement[] {
  const { zipfCoefficient, zipfExponent, fittedRankStart, fittedRankEnd, rSquared } = fit;
  if (zipfCoefficient === null || zipfExponent === null || fittedRankStart === null
    || fittedRankEnd === null || rSquared === null) return [];
  const frequency = (rank: number): number => zipfCoefficient * rank ** -zipfExponent;
  if (frequency(fittedRankEnd) < 0.7) return [];
  const from = Math.max(fittedRankStart, (zipfCoefficient / (highest * 1.7)) ** (1 / zipfExponent));
  const middle = Math.sqrt(fittedRankStart * fittedRankEnd);
  return [
    path([from, fittedRankEnd].map((rank) => [frame.x(rank), frame.y(frequency(rank))]), "fit"),
    text(frame.x(middle) + 14, frame.y(frequency(middle)) - 6,
      `Slope −${zipfExponent.toFixed(2)}, R² ${rSquared.toFixed(2)}`, "start", "say is-fitted has-halo"),
  ];
}

export function drawCoverage(
  curve: CurvePoint[],
  crossings: CorpusOverview["frequencyConcentration"]["exactTargetCrossings"],
  size: DrawSize,
): Drawing {
  const types = curve[curve.length - 1].rank;
  const frame = drawFrame(size.width, size.scale, {
    logarithmic: true, minimum: 1, maximum: types * 1.1, ticks: decadeTicks(1, types),
    name: "Most frequent types, logarithmic scale",
  }, { minimum: 0, maximum: 1, ticks: QUARTERS, show: wholePercent, name: "Share of tokens" });
  const points = curve.map((point): FigurePoint => {
    const subject = point.rank === 1 ? "The most frequent type" : `The ${whole(point.rank)} most frequent types`;
    const verb = point.rank === 1 ? "accounts" : "account";
    const share = `${verb} for ${percent(point.cumulativeShare)} of the tokens`;
    return {
      x: frame.x(point.rank), y: frame.y(point.cumulativeShare), lines: [subject, share], spoken: `${subject} ${share}`,
    };
  });
  return drawing(frame, [
    ...frame.marks,
    path(points.map((point) => [point.x, point.y]), "curve"),
    ...crossings.flatMap((crossing) => {
      const x = frame.x(crossing.firstRank);
      const y = frame.y(crossing.actualCumulativeShare);
      return [dot(x, y, 4.5), text(x - 11, y - (crossing.targetShare > 0.92 ? 14 : 2),
        `${wholePercent(crossing.targetShare)}: ${counted(crossing.firstRank, "type", "types")}`, "end", "say has-halo")];
    }),
  ], points);
}

/* Dispersion */

/** A share of the types in a band is only drawn when there are enough of them for percentiles. */
const FEWEST_TYPES_IN_BAND = 5;

export function drawBands(bands: CorpusProfile["dispersionBands"], size: DrawSize): Drawing {
  const { width, scale } = size;
  const shown = bands.flatMap((band) =>
    band.percentiles && band.typeCount >= FEWEST_TYPES_IN_BAND ? [{ ...band, percentiles: band.percentiles }] : []);
  const left = (width < 520 ? 104 : 168) * scale;
  const right = width - 22;
  const row = 42 * scale;
  const top = 14 * scale;
  const floor = top + shown.length * row + 4;
  const height = top + shown.length * row + 50 * scale;
  const at = (dispersion: number): number => left + dispersion * (right - left);
  const marks: SVGElement[] = [
    ...QUARTERS.flatMap((value) => [
      svg("line", { class: "corpus-gridline", x1: at(value), x2: at(value), y1: top, y2: floor }),
      text(at(value), floor + 18 * scale, String(value), "middle"),
    ]),
    text(right, height - 4, "DP", "end"),
  ];
  const points = shown.map((band, index): FigurePoint => {
    const y = top + row * (index + 0.5);
    const { p5, p25, p50, p75, p95 } = band.percentiles;
    const random = band.medianRandomDispersion;
    const name = band.maximumFrequency === null
      ? `${whole(band.minimumFrequency)} or more`
      : `${whole(band.minimumFrequency)} to ${whole(band.maximumFrequency)}`;
    const colour = `corpus-dp-${Math.min(9, Math.floor(p50 * 10))}`;
    marks.push(
      text(0, y - 1, name, "start", "row"),
      text(0, y + 15 * scale, counted(band.typeCount, "type", "types")),
      svg("line", { class: `corpus-band-range ${colour}`, x1: at(p5), x2: at(p95), y1: y, y2: y }),
      svg("line", { class: `corpus-band-middle ${colour}`, x1: at(p25), x2: at(p75), y1: y, y2: y }),
      ...(random === null ? [] : [
        svg("line", { class: "corpus-band-random", x1: at(random), x2: at(random), y1: y - 11, y2: y + 11 }),
      ]),
      svg("circle", { class: `corpus-band-median ${colour}`, cx: at(p50), cy: y, r: 5.5 }),
    );
    return {
      x: at(p50),
      y,
      row: true,
      lines: [
        `${name} occurrences`,
        `Median DP ${p50.toFixed(2)}`,
        ...(random === null ? [] : [`Median of random placement: ${random.toFixed(2)}`]),
        `Interquartile range: ${p25.toFixed(2)} to ${p75.toFixed(2)}`,
        `5th to 95th percentile: ${p5.toFixed(2)} to ${p95.toFixed(2)}`,
      ],
    };
  });
  return { width, height, marks, points };
}

export function drawRange(
  buckets: CorpusOverview["dispersion"]["profileBuckets"],
  documentCount: number,
  size: DrawSize,
): Drawing {
  const { width, scale } = size;
  const shown = buckets.filter((bucket) => bucket.lowerBound <= documentCount);
  const left = 92 * scale;
  const row = 27 * scale;
  const top = 26 * scale;
  const height = top + shown.length * row + 6;
  const most = Math.max(1, ...shown.map((bucket) => bucket.count));
  const at = (count: number): number => left + count / most * (width - 118 * scale - left);
  const marks: SVGElement[] = [
    text(0, 12 * scale, "Texts"),
    text(left, 12 * scale, "Types occurring in that number of texts"),
  ];
  const points = shown.map((bucket, index): FigurePoint => {
    const y = top + index * row;
    const share = bucket.count > 0 && (bucket.share ?? 0) < 0.001 ? "under 0.1%" : percent(bucket.share ?? 0);
    marks.push(
      text(0, y + 16 * scale, bucket.label.replace("–", " to "), "start", "row"),
      svg("g", { class: "corpus-ink" }, svg("rect", {
        x: left, y: y + 3, width: Math.max(1.5, at(bucket.count) - left), height: row - 8,
      })),
      text(Math.max(left + 1.5, at(bucket.count)) + 8, y + 16 * scale, `${whole(bucket.count)} (${share})`),
    );
    const frequent = bucket.sampleTypes.slice(0, 6).join(", ");
    return {
      x: (at(bucket.count) + left) / 2,
      y: top + (index + 0.5) * row,
      row: true,
      lines: [counted(bucket.count, "type", "types"), ...(frequent ? [`Most frequent: ${frequent}`] : [])],
    };
  });
  return { width, height, marks, points };
}

/**
 * The point that a key leads to. In a figure with more than one curve, left and right follow a curve,
 * and up and down pass to the nearest point of the other.
 */
export function stepPoint(points: FigurePoint[], from: number, key: string): number | null {
  const { curve, x } = points[from];
  if (curve === undefined) return stepAlong(from, key, points.length);
  const across = key === "ArrowUp" || key === "ArrowDown";
  const reached = points.flatMap((point, index) => (point.curve === curve) === across ? [] : [index]);
  if (across) {
    return reached.reduce((best, index) => Math.abs(points[index].x - x) < Math.abs(points[best].x - x) ? index : best);
  }
  const next = stepAlong(reached.indexOf(from), key, reached.length);
  return next === null ? null : reached[next];
}

/** The point that answers a position: the row under it, or the nearest along the horizontal axis. */
export function nearestPoint(points: FigurePoint[], x: number, y: number): number | null {
  let best: number | null = null;
  let bestDistance = Infinity;
  points.forEach((point, index) => {
    const distance = point.row ? Math.abs(point.y - y) : (point.x - x) ** 2 + ((point.y - y) * 0.35) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  if (best === null) return null;
  return bestDistance < (points[best].row ? 22 : 2400) ? best : null;
}
