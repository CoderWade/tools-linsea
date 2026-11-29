import { describe, expect, it } from "vitest";
import { ratesFromMirror, beijingDay, daysBetween } from "../../../server/mirror.mjs";

/**
 * The mirror feeds four card networks. Getting the orientation wrong silently
 * inverts every rate, and accepting a stale file would serve last week's numbers
 * as if they were today's.
 */
describe("ratesFromMirror", () => {
  it("reads the USD-based orientation used by Visa, Mastercard and UnionPay", () => {
    const payload = {
      curDate: "2026-11-29",
      exchangeRateJson: [
        { transCur: "USD", baseCur: "CNY", rateData: 6.6597 },
        { transCur: "USD", baseCur: "EUR", rateData: 0.9153 },
        { transCur: "AED", baseCur: "CNY", rateData: 1.81 },
      ],
    };
    const rates = ratesFromMirror(payload);
    expect(rates.CNY).toBeCloseTo(6.6597, 6);
    expect(rates.EUR).toBeCloseTo(0.9153, 6);
    expect(rates).not.toHaveProperty("AED");
  });

  it("inverts the JCB orientation, where USD is the base", () => {
    // JCB publishes "1 CNY = 0.15052 USD", so 1 USD is 1/0.15052 CNY.
    const payload = {
      curDate: "2026-11-27",
      exchangeRateJson: [
        { transCur: "CNY", baseCur: "USD", rateData: 0.1505219178 },
        { transCur: "EUR", baseCur: "USD", rateData: 1.1 },
      ],
    };
    const rates = ratesFromMirror(payload);
    expect(rates.CNY).toBeCloseTo(1 / 0.1505219178, 6);
    expect(rates.CNY).toBeGreaterThan(6);
    expect(rates.EUR).toBeCloseTo(1 / 1.1, 6);
  });

  it("ignores JCB's single stray USD-transCur row when choosing orientation", () => {
    // A real JCB file contains one USD-as-transCur row; picking the orientation
    // by "any row matches" would invert the other 161 currencies.
    const payload = {
      curDate: "2026-11-27",
      exchangeRateJson: [
        { transCur: "USD", baseCur: "USD", rateData: 1 },
        { transCur: "CNY", baseCur: "USD", rateData: 0.15 },
        { transCur: "JPY", baseCur: "USD", rateData: 0.00625 },
      ],
    };
    const rates = ratesFromMirror(payload);
    expect(rates.CNY).toBeCloseTo(1 / 0.15, 6);
    expect(rates.JPY).toBeCloseTo(160, 6);
  });

  it("drops non-positive and non-finite values", () => {
    const payload = {
      exchangeRateJson: [
        { transCur: "USD", baseCur: "CNY", rateData: 6.66 },
        { transCur: "USD", baseCur: "AAA", rateData: 0 },
        { transCur: "USD", baseCur: "BBB", rateData: -1 },
        { transCur: "USD", baseCur: "CCC", rateData: Number.NaN },
      ],
    };
    expect(Object.keys(ratesFromMirror(payload))).toEqual(["CNY"]);
  });

  it("ignores malformed currency codes", () => {
    const payload = {
      exchangeRateJson: [
        { transCur: "USD", baseCur: "CNY", rateData: 6.66 },
        { transCur: "USD", baseCur: "TOOLONG", rateData: 1 },
        { transCur: "USD", baseCur: "ab", rateData: 1 },
      ],
    };
    expect(Object.keys(ratesFromMirror(payload))).toEqual(["CNY"]);
  });

  it("returns an empty map for a payload without rows", () => {
    expect(ratesFromMirror(null)).toEqual({});
    expect(ratesFromMirror({})).toEqual({});
    expect(ratesFromMirror({ exchangeRateJson: [] })).toEqual({});
  });
});

describe("freshness", () => {
  it("formats the Beijing calendar day", () => {
    // 2026-11-29 20:00 UTC is already 2026-11-30 in Asia/Shanghai.
    expect(beijingDay(new Date("2026-11-29T20:00:00Z"))).toBe("2026-11-30");
    expect(beijingDay(new Date("2026-11-29T02:00:00Z"))).toBe("2026-11-29");
  });

  it("counts whole days between stamps", () => {
    expect(daysBetween("2026-11-27", "2026-11-29")).toBe(2);
    expect(daysBetween("2026-11-29", "2026-11-29")).toBe(0);
  });

  it("yields NaN for an unparseable stamp so the caller rejects it", () => {
    expect(Number.isNaN(daysBetween("garbage", "2026-11-29"))).toBe(true);
  });
});
