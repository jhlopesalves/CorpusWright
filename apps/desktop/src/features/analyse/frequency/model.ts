/** The rates of the former Frequency list and its table of a word in every text. No screen uses them at present. */
export type FrequencyRateScale = "off" | "per10k" | "per100k" | "perMillion";

export const DEFAULT_FREQUENCY_RATE_SCALE: FrequencyRateScale = "off";

export function frequencyRateLabel(scale: FrequencyRateScale): string | null {
  switch (scale) {
    case "off":
      return null;
    case "per10k":
      return "Per 10k";
    case "per100k":
      return "Per 100k";
    case "perMillion":
      return "Per million";
  }
}

export interface FrequencyRateValues {
  per10k: number;
  perMillion?: number;
}

export function frequencyRateValue(
  scale: FrequencyRateScale,
  values: FrequencyRateValues,
): number | null {
  switch (scale) {
    case "off":
      return null;
    case "per10k":
      return values.per10k;
    case "per100k":
      return values.per10k * 10;
    case "perMillion":
      return values.perMillion ?? values.per10k * 100;
  }
}

export function frequencyDistributionColumnLabels(
  rateScale: FrequencyRateScale = DEFAULT_FREQUENCY_RATE_SCALE,
): string[] {
  const rateLabel = frequencyRateLabel(rateScale);
  return [
    "Document/File",
    "Count",
    "Document tokens",
    ...(rateLabel ? [rateLabel] : []),
    "Bar",
  ];
}

export interface FrequencyDistributionBarValues extends FrequencyRateValues {
  count: number;
}

export function frequencyDistributionBarValue(
  scale: FrequencyRateScale,
  values: FrequencyDistributionBarValues,
): number {
  return scale === "off" ? values.count : frequencyRateValue(scale, values) ?? 0;
}
