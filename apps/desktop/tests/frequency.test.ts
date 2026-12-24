import {
  DEFAULT_FREQUENCY_RATE_SCALE,
  frequencyDistributionBarValue,
  frequencyDistributionColumnLabels,
  frequencyRateValue,
} from "../src/features/analyse/frequency/model.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertSameArray(actual: string[], expected: string[], message: string): void {
  assert(
    actual.length === expected.length && actual.every((value, index) => value === expected[index]),
    `${message}: expected ${expected.join(" | ")}, got ${actual.join(" | ")}`,
  );
}

assert(DEFAULT_FREQUENCY_RATE_SCALE === "off", "Rate control should default to Off");
assert(frequencyRateValue("per10k", { per10k: 12.5, perMillion: 1250 }) === 12.5, "per 10k should use the per-10k value");
assert(frequencyRateValue("per100k", { per10k: 12.5, perMillion: 1250 }) === 125, "per 100k should derive from per 10k");
assert(frequencyRateValue("perMillion", { per10k: 12.5, perMillion: 1250 }) === 1250, "per million should use the per-million value when present");

assertSameArray(
  frequencyDistributionColumnLabels(),
  ["Document/File", "Count", "Document tokens", "Bar"],
  "Default drill-down should render document tokens without a rate column",
);
assertSameArray(
  frequencyDistributionColumnLabels("per100k"),
  ["Document/File", "Count", "Document tokens", "Per 100k", "Bar"],
  "Rate-enabled drill-down should render the selected rate column",
);
assert(
  frequencyDistributionBarValue("off", { count: 7, per10k: 3.5, perMillion: 350 }) === 7,
  "Default drill-down bar should use raw count",
);
assert(
  frequencyDistributionBarValue("perMillion", { count: 7, per10k: 3.5, perMillion: 350 }) === 350,
  "Rate-enabled drill-down bar should use the selected rate",
);
