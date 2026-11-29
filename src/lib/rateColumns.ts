// Column order for the exchange rate table.
//
// The header and the row cells are built from two separate lists, and they have
// drifted once already: VISA and JCB were moved in the header but not in the
// rows, so every column after Mastercard displayed its neighbour's value -
// currency-api showed the spread percentage and the spread column showed a rate.
//
// Both lists are now generated from this single definition, so a column can only
// exist in one place.

export type ExchangeColumn =
  | "unionpay"
  | "mastercard"
  | "visa"
  | "jcb"
  | "google"
  | "sina"
  | "xe"
  | "reference"
  | "backup"
  | "spread";

/**
 * The rate columns, in display order.
 *
 * Card networks come first because they are the official clearing rates, then
 * the reference feeds, then the derived spread (which is computed from the
 * others and therefore reads best last).
 */
export const EXCHANGE_COLUMNS: readonly ExchangeColumn[] = [
  "unionpay",
  "mastercard",
  "visa",
  "jcb",
  "google",
  "sina",
  "xe",
  "reference",
  "backup",
  "spread",
] as const;

/** Chinese labels, keyed by column. */
export const EXCHANGE_COLUMN_LABELS: Record<ExchangeColumn, string> = {
  unionpay: "银联",
  mastercard: "MASTERCARD",
  visa: "VISA",
  jcb: "JCB",
  google: "平行市场 Google",
  sina: "官方① 新浪",
  xe: "官方② XE",
  reference: "currency-api",
  backup: "ExchangeRate-API",
  spread: "平台差异",
};
