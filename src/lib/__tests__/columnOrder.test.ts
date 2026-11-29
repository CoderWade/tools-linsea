import { describe, expect, it } from "vitest";
import { EXCHANGE_COLUMN_LABELS, EXCHANGE_COLUMNS } from "../rateColumns";

/**
 * The exchange table renders its header and its row cells from EXCHANGE_COLUMNS,
 * so these tests guard the one definition both sides share.
 *
 * This replaced a source-parsing test: that one worked, but needed node:fs in a
 * browser-targeted test file and would have broken on any refactor of App.tsx.
 */
describe("EXCHANGE_COLUMNS", () => {
  it("starts with the four card networks in order", () => {
    expect(EXCHANGE_COLUMNS.slice(0, 4)).toEqual(["unionpay", "mastercard", "visa", "jcb"]);
  });

  it("puts the reference feeds after the card networks", () => {
    expect(EXCHANGE_COLUMNS.slice(4, 7)).toEqual(["google", "sina", "xe"]);
    expect(EXCHANGE_COLUMNS.slice(7, 9)).toEqual(["reference", "backup"]);
  });

  it("ends with the derived spread column", () => {
    expect(EXCHANGE_COLUMNS[EXCHANGE_COLUMNS.length - 1]).toBe("spread");
  });

  it("has no duplicate columns", () => {
    expect(new Set(EXCHANGE_COLUMNS).size).toBe(EXCHANGE_COLUMNS.length);
  });

  it("labels every column", () => {
    for (const column of EXCHANGE_COLUMNS) {
      expect(EXCHANGE_COLUMN_LABELS[column]).toBeTruthy();
    }
    expect(Object.keys(EXCHANGE_COLUMN_LABELS).sort()).toEqual([...EXCHANGE_COLUMNS].sort());
  });
});
