// Types for the Exchange Rate tool.
//
// Every column in the table is a real feed with a named upstream. There is no
// derived or estimated value anywhere: if a source has no rate for a currency,
// the cell renders an em dash instead of inventing a number.

export type RateSortKey =
  | "code"
  | "unionpay"
  | "mastercard"
  | "visa"
  | "jcb"
  | "google"
  | "sina"
  | "xe"
  | "reference"
  | "spread";

export type RateEntry = {
  /** currency-api daily snapshot value (1 USD = X of this currency). */
  reference?: number | null;
  /** ExchangeRate-API backup feed. */
  backup?: number | null;
  // Per-source real rates, when available for a currency.
  sina?: number | null;
  xe?: number | null;
  google?: number | null;
  unionpay?: number | null;
  mastercard?: number | null;
  visa?: number | null;
};

/** Guard so callers never render NaN or negatives. */
export function isUsableRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** A single source's quote for one currency, used for the spread calculation. */
export type SpreadSource = { key: string; label: string; value: number };

/** Result of comparing the available sources for one currency. */
export type SpreadResult = {
  /** Max deviation from the median, as a percentage. */
  spreadPct: number;
  /** The median quote the deviation is measured against. */
  median: number;
  /** The cheapest and dearest available quotes. */
  min: SpreadSource;
  max: SpreadSource;
  /** How many sources contributed. */
  count: number;
};

/**
 * Compare every available source for one currency.
 *
 * The median is used rather than the mean so a single wild outlier (a stale
 * quote, a redenominated currency) cannot drag the baseline toward itself.
 *
 * Returns null when fewer than two sources have data: a single quote has no
 * spread, and ranking such a currency as "0% difference" would wrongly put it
 * above currencies that genuinely agree. Callers sort nulls last.
 */
export function computeSpread(sources: SpreadSource[]): SpreadResult | null {
  const usable = sources.filter((s) => isUsableRate(s.value));
  if (usable.length < 2) return null;

  const sorted = [...usable].sort((a, b) => a.value - b.value);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid].value : (sorted[mid - 1].value + sorted[mid].value) / 2;

  let spreadPct = 0;
  for (const item of usable) {
    const deviation = Math.abs(item.value / median - 1) * 100;
    if (deviation > spreadPct) spreadPct = deviation;
  }

  return {
    spreadPct,
    median,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    count: usable.length,
  };
}

/**
 * Sources that participate in the spread, in display order.
 *
 * Visa is deliberately excluded: the configured endpoint is the sandbox, whose
 * numbers are simulated and can differ from the market by tens of percent, which
 * would swamp every real disagreement.
 */
export const SPREAD_SOURCE_ORDER = [
  "unionpay",
  "mastercard",
  "google",
  "sina",
  "xe",
  "reference",
  "backup",
] as const;

export type SpreadSourceKey = (typeof SPREAD_SOURCE_ORDER)[number];
