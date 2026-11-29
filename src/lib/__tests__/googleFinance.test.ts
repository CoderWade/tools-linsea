import { describe, expect, it } from "vitest";

/**
 * Google Finance parsing.
 *
 * Google reshuffles its markup regularly, and the exchange-rate column has
 * silently degraded twice. These tests pin every pattern the relay relies on so
 * a future markup change fails here instead of emptying the column in production.
 *
 * The parser is duplicated from server/source-proxy.mjs because that module
 * starts an HTTP server on import; keep the two in sync.
 */
function parseGooglePrice(html: string, code: string): number | null {
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`"USD / ${escaped}"\\s*,\\s*\\d+\\s*,\\s*null\\s*,\\s*\\[\\s*([0-9]+(?:\\.[0-9]+)?)`),
    new RegExp(`,\\s*([0-9]+\\.[0-9]{3,8})\\s*,\\s*"USD / ${escaped}"`),
    /"(?:\/g\/|\/m\/)[0-9a-z]+",null(?:,null){6},([0-9]+(?:\.[0-9]+)?)/,
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value > 0) return value;
    }
  }
  return null;
}

describe("Google Finance parsing", () => {
  it("reads the quote-table shape still used by most pairs", () => {
    const html = `...["USD / CNY",123,null,[6.66449848,0]...`;
    expect(parseGooglePrice(html, "CNY")).toBeCloseTo(6.66449848, 8);
  });

  it("reads the reversed quote-table shape", () => {
    // Pattern 2 needs a value of at least three decimals followed by the label.
    const html = `...123,6.83005,"USD / HKD"...`;
    expect(parseGooglePrice(html, "HKD")).toBeCloseTo(6.83005, 8);
  });

  it("falls back to the ds:3 payload when the label is gone", () => {
    // Real shape observed when the readable "USD / EUR" label disappeared.
    const html = `AF_initDataCallback({key: 'ds:3', hash: '6', data:[[["/g/11bvvzlhck",null,null,null,null,null,null,null,0.9132,null]]]})`;
    expect(parseGooglePrice(html, "EUR")).toBeCloseTo(0.9132, 6);
  });

  it("accepts the /m/ id form in the ds:3 payload", () => {
    const html = `[["/m/02l6h",null,null,null,null,null,null,null,7.83,null]]`;
    expect(parseGooglePrice(html, "HKD")).toBeCloseTo(7.83, 6);
  });

  it("does not mistake the securities sidebar price for the rate", () => {
    // 712.20 appears in an unrelated widget on the page; the parser must ignore
    // it rather than reporting a price of 712 for every currency.
    const html = `<div class="N6SYTe"><span>712.20</span></div>`;
    expect(parseGooglePrice(html, "CNY")).toBeNull();
  });

  it("returns null when the currency genuinely has no quote", () => {
    expect(parseGooglePrice(`<html>no data here</html>`, "KPW")).toBeNull();
  });

  it("ignores zero and negative values", () => {
    expect(parseGooglePrice(`["USD / CNY",123,null,[0]`, "CNY")).toBeNull();
  });

  it("does not leak one pair's price into another", () => {
    const html = `["USD / EUR",1,null,[0.9132]`;
    expect(parseGooglePrice(html, "CNY")).toBeNull();
  });
});

/**
 * Breaker policy.
 *
 * The column once dropped to 45 of 160 currencies because the breaker tripped on
 * the very first failure: a single connection reset silenced Google for the next
 * 15 minutes of a 30-minute sweep.
 */
function classify(message: string): "blocked" | "transient" {
  const looksBlocked = /\b(403|429)\b|blocked|denied|captcha|unusual traffic/i.test(message);
  return looksBlocked ? "blocked" : "transient";
}

describe("Google breaker classification", () => {
  it("treats an explicit block as blocked", () => {
    expect(classify("HTTP 403 from www.google.com")).toBe("blocked");
    expect(classify("HTTP 429 from www.google.com")).toBe("blocked");
    expect(classify("unusual traffic detected")).toBe("blocked");
    expect(classify("Access denied")).toBe("blocked");
  });

  it("treats network hiccups and parse misses as transient", () => {
    expect(classify("fetch failed")).toBe("transient");
    expect(classify("ECONNRESET")).toBe("transient");
    expect(classify("The operation was aborted")).toBe("transient");
    expect(classify("no price in page for CNY")).toBe("transient");
  });

  it("does not trip on a transient failure alone", () => {
    // Three transient misses in a row must leave the breaker closed.
    const messages = ["fetch failed", "ECONNRESET", "no price in page for XYZ"];
    const blockedCount = messages.filter((m) => classify(m) === "blocked").length;
    expect(blockedCount).toBe(0);
  });
});
