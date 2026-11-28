import { describe, expect, it } from "vitest";
import { computeSpread, type SpreadSource } from "../rates";

const s = (key: string, value: number): SpreadSource => ({ key, label: key, value });

describe("computeSpread", () => {
  it("returns null when no source has data", () => {
    expect(computeSpread([])).toBeNull();
  });

  it("returns null when only one source has data", () => {
    // A single quote has no spread. Treating it as 0% would rank it above
    // currencies that genuinely agree, so it must sort last instead.
    expect(computeSpread([s("sina", 6.67)])).toBeNull();
  });

  it("ignores non-positive and non-finite values", () => {
    const result = computeSpread([s("sina", 6.6), s("xe", 6.7), s("google", 0), s("unionpay", Number.NaN)]);
    expect(result).not.toBeNull();
    expect(result!.count).toBe(2);
  });

  it("computes max deviation from the median", () => {
    // median of [6.60, 6.70, 6.70] is 6.70; 6.60 is 1.4925% below it.
    const result = computeSpread([s("a", 6.6), s("b", 6.7), s("c", 6.7)])!;
    expect(result.median).toBeCloseTo(6.7, 10);
    expect(result.spreadPct).toBeCloseTo(1.4925, 3);
    expect(result.min.value).toBe(6.6);
    expect(result.max.value).toBe(6.7);
  });

  it("averages the two middle values for an even count", () => {
    const result = computeSpread([s("a", 1), s("b", 2), s("c", 3), s("d", 4)])!;
    expect(result.median).toBe(2.5);
    expect(result.spreadPct).toBeCloseTo(60, 10); // 1 vs 2.5 -> 60%
  });

  it("reports 0% when every source agrees", () => {
    const result = computeSpread([s("a", 6.7), s("b", 6.7), s("c", 6.7)])!;
    expect(result.spreadPct).toBe(0);
    expect(result.count).toBe(3);
  });

  it("resists a single wild outlier thanks to the median", () => {
    // Visa-like sandbox noise: one source 20% off, three tightly grouped.
    const result = computeSpread([s("a", 6.6), s("b", 6.61), s("c", 6.62), s("outlier", 8.0)])!;
    // median of [6.6, 6.61, 6.62, 8.0] = (6.61+6.62)/2 = 6.615
    expect(result.median).toBeCloseTo(6.615, 3);
    // The outlier is what drives the max deviation, not the baseline.
    expect(result.max.key).toBe("outlier");
    expect(result.spreadPct).toBeGreaterThan(20);
  });

  it("does not mutate the caller's array", () => {
    const input = [s("a", 3), s("b", 1), s("c", 2)];
    const snapshot = input.map((i) => i.value);
    computeSpread(input);
    expect(input.map((i) => i.value)).toEqual(snapshot);
  });
});
