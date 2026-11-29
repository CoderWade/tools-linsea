// Card-network rates from the cary17/daily-exchange-rates mirror.
//
// Why this exists: Visa's public calculator endpoint (/cmsapi/fx/rates) sits
// behind a Cloudflare bot challenge that rejects both plain HTTP clients and
// headless Chrome from a datacenter IP. That project runs a real browser across
// 27 regional Visa sites from many GitHub runners, so it gets the genuine
// card-network rates we cannot fetch ourselves.
//
// Those numbers are not the sandbox: USD->CNY reads ~6.66, matching the market,
// where the sandbox API answers 6.2418.
//
// Every feed here is a fallback chain: mirror first, our own scraper second.
// A stale mirror file is treated as a failure, so a project that stops updating
// silently degrades to the live source instead of serving last week's rates.

const MIRROR_BASE = "https://raw.githubusercontent.com/cary17/daily-exchange-rates/data/latest";
const DEFAULT_TIMEOUT_MS = Number(process.env.MIRROR_TIMEOUT_MS || 45_000);
/** A mirror file older than this many days is not used at all. */
const MAX_AGE_DAYS = Number(process.env.MIRROR_MAX_AGE_DAYS || 3);

/** Feeds the mirror publishes, and the JSON file that holds each one. */
export const MIRROR_FEEDS = {
  visa: "visa.json",
  mastercard: "mastercard.json",
  unionpay: "unionpay.json",
  jcb: "jcb-usd-mid.json",
};

/**
 * Beijing-time calendar day, matching how the mirror stamps `curDate`.
 * Using UTC here would reject a file published "today" in Asia/Shanghai.
 */
function beijingDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Whole days between two YYYY-MM-DD strings; NaN if either will not parse. */
function daysBetween(from, to) {
  const a = new Date(`${from}T00:00:00Z`).getTime();
  const b = new Date(`${to}T00:00:00Z`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Convert a mirror payload into `1 USD = X` rates.
 *
 * Every feed uses the same shape: { curDate, exchangeRateJson: [
 *   { transCur, baseCur, rateData } ] }, where rateData is "1 transCur = N baseCur".
 * Filtering transCur === "USD" therefore yields "1 USD = N baseCur" directly.
 * JCB's file is already USD-based the other way round, so it is detected by
 * checking which side carries USD.
 */
export function ratesFromMirror(payload) {
  const rows = payload?.exchangeRateJson;
  if (!Array.isArray(rows) || !rows.length) return {};

  const out = {};
  const usdAsTrans = rows.filter((r) => r && r.transCur === "USD");
  const usdAsBase = rows.filter((r) => r && r.baseCur === "USD");

  // Decide by which side carries USD for the bulk of the file. JCB also ships a
  // single stray transCur="USD" row, so "any row matches" is not enough: it must
  // be the dominant orientation.
  if (usdAsTrans.length > usdAsBase.length) {
    for (const row of usdAsTrans) {
      const value = Number(row.rateData);
      if (Number.isFinite(value) && value > 0 && /^[A-Z]{3}$/.test(row.baseCur)) {
        out[row.baseCur] = value;
      }
    }
    return out;
  }

  // JCB publishes "1 <currency> = N USD"; invert to keep the table's convention.
  for (const row of usdAsBase) {
    const perUsd = Number(row.rateData);
    if (Number.isFinite(perUsd) && perUsd > 0 && /^[A-Z]{3}$/.test(row.transCur)) {
      out[row.transCur] = 1 / perUsd;
    }
  }
  return out;
}

/**
 * Fetch one mirror feed. Throws when the file is unreachable or stale so the
 * caller can move on to its own scraper.
 */
export async function fetchMirrorFeed(feed) {
  const file = MIRROR_FEEDS[feed];
  if (!file) throw new Error(`unknown mirror feed: ${feed}`);

  const url = `${MIRROR_BASE}/${file}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
      // GitHub serves this through a CDN; a stale copy would defeat the point.
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`mirror ${feed}: HTTP ${response.status}`);
    const payload = await response.json();

    const date = typeof payload?.curDate === "string" ? payload.curDate : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`mirror ${feed}: missing curDate`);

    const age = daysBetween(date, beijingDay());
    if (!Number.isFinite(age) || age > MAX_AGE_DAYS || age < 0) {
      throw new Error(`mirror ${feed}: stale (curDate ${date}, ${age} days old)`);
    }

    const rates = ratesFromMirror(payload);
    const count = Object.keys(rates).length;
    if (!count) throw new Error(`mirror ${feed}: no USD-based rates`);

    return { date, rates, count, ageDays: age };
  } finally {
    clearTimeout(timer);
  }
}

export { beijingDay, daysBetween };
