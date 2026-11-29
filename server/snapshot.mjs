// Daily snapshot service for the exchange-rate table.
//
// The table used to be fetched by whichever browser happened to open the page
// during the 17:00-18:00 window. That meant no page open = no fresh data, and
// every visitor triggered their own full sweep.
//
// This module does the sweep once, server-side, and writes a JSON snapshot that
// the frontend simply reads:
//
//   /api/snapshot          latest snapshot (any age)
//   /api/snapshot/refresh  force a fresh sweep now (used by the timer)
//   /api/snapshot/health   service status
//
// Scheduled by systemd (deploy/timeminer-tools-snapshot.timer) at 17:00 local.

import http from "node:http";
import { mkdir, readFile, writeFile, readdir, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fetchMirrorFeed } from "./mirror.mjs";

const PORT = Number(process.env.SNAPSHOT_PORT || 8792);
const DIR = process.env.SNAPSHOT_DIR || "/app/data";
const KEEP_DAYS = Number(process.env.SNAPSHOT_KEEP_DAYS || 14);

/**
 * The Google/XE sweep alone needs ~31 min, which leaves roughly 15 min of the
 * one-hour window for a Mastercard retry after the relay's 30-min cooldown has
 * been reached. One retry at +14 min fits; a second would overrun the window.
 */
const RETRY_SOURCES = ["mastercard"];
/** Single retry, late enough for the relay cooldown to have expired. */
const RETRY_DELAY_MS = [14 * 60_000];
const MAX_RETRIES = RETRY_DELAY_MS.length;
/** Hard stop for the whole sweep: never let it run past the refresh window. */
const BUDGET_MS = Number(process.env.SNAPSHOT_BUDGET_MS || 52 * 60_000);


const ISO_NUMERIC_SAFE = /^[A-Z]{3}$/;

/** Gather every feed in parallel; failures degrade to empty maps, never throw. */
async function collect() {
  const endpoints = {
    unionpay: `http://127.0.0.1:${process.env.UNIONPAY_PROXY_PORT || 8788}`,
    sources: `http://127.0.0.1:${process.env.SOURCE_PROXY_PORT || 8789}`,
    visa: `http://127.0.0.1:${process.env.VISA_PROXY_PORT || 8790}`,
    mastercard: `http://127.0.0.1:${process.env.MC_PROXY_PORT || 8791}`,
  };

  const today = new Date();
  const stamps = [];
  for (let back = 0; back < 4; back++) {
    const d = new Date(today);
    d.setDate(d.getDate() - back);
    stamps.push(`${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`);
  }

  const errors = {};

  async function getJson(url, label) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 600_000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (error) {
      errors[label] = (error && error.message) || String(error);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // UnionPay: step back over weekends/holidays until a file exists.
  let unionpay = null;
  for (const stamp of stamps) {
    const data = await getJson(`${endpoints.unionpay}/api/unionpay?date=${stamp}`, `unionpay:${stamp}`);
    if (data && data.ok && Array.isArray(data.entries) && data.entries.length) {
      unionpay = data;
      delete errors[`unionpay:${stamp}`];
      break;
    }
  }

  // Reference feeds come from the same relays the browser used.
  const [unp, unionpayMirror, sources, visa, mastercard, jcb] = await Promise.all([
    Promise.resolve(unionpay),
    (async () => {
      try {
        const feed = await fetchMirrorFeed("unionpay");
        console.log(`[snapshot] unionpay <- mirror (${feed.date}, ${feed.count} codes)`);
        return { rates: feed.rates, date: feed.date, via: "mirror" };
      } catch (error) {
        console.log(`[snapshot] unionpay mirror failed (${error.message}); falling back to relay`);
        errors["unionpay:mirror"] = error.message;
        return { rates: {}, date: "", via: "none" };
      }
    })(),
    (async () => {
      const out = { google: {}, sina: {}, xe: {}, errors: {} };
      // The relay paces Google/XE at ~11-12s per currency. It also caps how many
      // uncached codes one call may request, because Cloudflare cuts an origin
      // response at ~100s. Follow the `deferred` list until everything is swept.
      const batchSize = 8;
      let queue = [...ALL_CODES];
      let pass = 0;
      while (queue.length && pass < 40) {
        const batch = queue.slice(0, batchSize);
        const part = await getJson(`${endpoints.sources}/api/sources?codes=${batch.join(",")}`, `sources:${pass}`);
        if (!part) {
          // A failed call should not spin forever on the same codes.
          break;
        }
        if (part.rates) {
          Object.assign(out.google, part.rates.google || {});
          Object.assign(out.sina, part.rates.sina || {});
          Object.assign(out.xe, part.rates.xe || {});
        }
        const deferred = Array.isArray(part.deferred) ? part.deferred : [];
        delete errors[`sources:${pass}`];
        if (deferred.length) {
          // Retried immediately: the ones just fetched are now cached, so the
          // next call spends its budget on the remainder.
          queue = deferred;
        } else {
          queue = queue.slice(batch.length);
        }
        pass += 1;
      }
      return out;
    })(),
    // Card networks: mirror first, own scraper second. See server/mirror.mjs for
    // why the mirror is preferred (Visa's calculator rejects datacenter IPs).
    (async () => {
      try {
        const feed = await fetchMirrorFeed("visa");
        console.log(`[snapshot] visa <- mirror (${feed.date}, ${feed.count} codes)`);
        return { rates: feed.rates, env: "mirror", date: feed.date, via: "mirror" };
      } catch (error) {
        console.log(`[snapshot] visa mirror failed (${error.message}); falling back to scraper`);
        errors["visa:mirror"] = error.message;
        const fallback = await getJson(`${endpoints.visa}/api/visa?codes=${ALL_CODES}`, "visa");
        return fallback
          ? { rates: fallback.rates || {}, env: fallback.env || "", date: "", via: "scraper" }
          : { rates: {}, env: "", date: "", via: "none" };
      }
    })(),
    (async () => {
      try {
        const feed = await fetchMirrorFeed("mastercard");
        console.log(`[snapshot] mastercard <- mirror (${feed.date}, ${feed.count} codes)`);
        return { rates: feed.rates, date: feed.date, via: "mirror" };
      } catch (error) {
        console.log(`[snapshot] mastercard mirror failed (${error.message}); falling back to scraper`);
        errors["mastercard:mirror"] = error.message;
        const fallback = await getJson(`${endpoints.mastercard}/api/mastercard?codes=${ALL_CODES}`, "mastercard");
        return fallback
          ? { rates: fallback.rates || {}, date: fallback.fxDate || "", via: "scraper" }
          : { rates: {}, date: "", via: "none" };
      }
    })(),
    // JCB has no scraper of its own; the mirror is the only source.
    (async () => {
      try {
        const feed = await fetchMirrorFeed("jcb");
        console.log(`[snapshot] jcb <- mirror (${feed.date}, ${feed.count} codes)`);
        return { rates: feed.rates, date: feed.date, via: "mirror" };
      } catch (error) {
        console.log(`[snapshot] jcb mirror failed: ${error.message}`);
        errors["jcb:mirror"] = error.message;
        return { rates: {}, date: "", via: "none" };
      }
    })(),
  ]);

  return {
    unionpay: unp,
    // UnionPay prefers the mirror too: its own file is a cross-rate matrix, while
    // the mirror publishes a ready-made USD base covering all 160 currencies.
    unionpayMirror,
    sources,
    visa,
    mastercard,
    jcb,
    errors,
  };
}

/**
 * The relay APIs take currency codes; keep the list here so the snapshot service
 * does not need to import the frontend bundle.
 */
const ALL_CODES = (
  process.env.SNAPSHOT_CODES ||
  "AED,AFN,ALL,AMD,ANG,AOA,ARS,AUD,AWG,AZN,BAM,BBD,BDT,BGN,BHD,BIF,BMD,BND,BOB,BRL,BSD,BTN,BWP,BYN,BZD,CAD,CDF,CHF,CLP,CNY,COP,CRC,CUP,CVE,CZK,DJF,DKK,DOP,DZD,EGP,ERN,ETB,EUR,FJD,FKP,GBP,GEL,GHS,GIP,GMD,GNF,GTQ,GYD,HKD,HNL,HTG,HUF,IDR,ILS,INR,IQD,IRR,ISK,JMD,JOD,JPY,KES,KGS,KHR,KMF,KPW,KRW,KWD,KYD,KZT,LAK,LBP,LKR,LRD,LSL,LYD,MAD,MDL,MGA,MKD,MMK,MNT,MOP,MRU,MUR,MVR,MWK,MXN,MYR,MZN,NAD,NGN,NIO,NOK,NPR,NZD,OMR,PAB,PEN,PGK,PHP,PKR,PLN,PYG,QAR,RON,RSD,RUB,RWF,SAR,SBD,SCR,SDG,SEK,SGD,SHP,SLE,SOS,SRD,SSP,STN,SVC,SYP,SZL,THB,TJS,TMT,TND,TOP,TRY,TTD,TWD,TZS,UAH,UGX,UYU,UZS,VES,VND,VUV,WST,XAF,XCD,XOF,XPF,YER,ZAR,ZMW,ZWL"
).split(",").filter((c) => ISO_NUMERIC_SAFE.test(c));

/** UnionPay quotes against many bases; convert to "1 USD = X". */
function unionPayToUsd(entries) {
  const byBase = new Map();
  for (const e of entries || []) {
    if (!Number.isFinite(e.rateData) || e.rateData <= 0) continue;
    const list = byBase.get(e.baseCur) || [];
    list.push(e);
    byBase.set(e.baseCur, list);
  }
  const usdGroup = byBase.get("USD");
  if (usdGroup && usdGroup.length > 50) {
    const rates = { USD: 1 };
    for (const { transCur, rateData } of usdGroup) {
      if (transCur !== "USD") rates[transCur] = 1 / rateData;
    }
    return rates;
  }
  let bestBase = "";
  let best = [];
  for (const [base, list] of byBase) {
    if (list.some((i) => i.transCur === "USD") && list.length > best.length) {
      bestBase = base;
      best = list;
    }
  }
  if (!bestBase) return { USD: 1 };
  const perUsd = best.find((i) => i.transCur === "USD").rateData;
  const rates = { USD: 1 };
  for (const { transCur, rateData } of best) {
    if (transCur !== "USD") rates[transCur] = perUsd / rateData;
  }
  if (!rates[bestBase]) rates[bestBase] = perUsd;
  return rates;
}

/** Build the same shape the frontend already caches. */
function buildSnapshot(collected) {
  const { unionpay, unionpayMirror, sources, visa, mastercard, jcb } = collected;

  // Prefer the mirror's ready-made USD base; the relay's cross-rate matrix is
  // the fallback and covers fewer currencies.
  const mirrorUp = unionpayMirror?.rates || {};
  const relayUp = unionPayToUsd(unionpay?.entries);
  const unionPayRates = Object.keys(mirrorUp).length ? mirrorUp : relayUp;
  const upDate = unionpayMirror?.date || unionpay?.date || "";

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    unionPay: unionPayRates,
    unionPayDate: upDate,
    unionPayNote: upDate ? `银联 ${upDate} 官方清算汇率` : "银联未取到数据",
    unionPaySource: unionpayMirror?.via === "mirror" ? "mirror" : "relay",
    google: sources?.google || {},
    sina: sources?.sina || {},
    xe: sources?.xe || {},
    visa: visa?.rates || {},
    visaEnv: visa?.env || "",
    visaDate: visa?.date || "",
    visaSource: visa?.via || "none",
    mastercard: mastercard?.rates || {},
    mastercardDate: mastercard?.date || "",
    mastercardSource: mastercard?.via || "none",
    jcb: jcb?.rates || {},
    jcbDate: jcb?.date || "",
    jcbSource: jcb?.via || "none",
    errors: collected.errors || {},
  };
}

async function save(snapshot) {
  await mkdir(DIR, { recursive: true });
  const day = snapshot.generatedAt.slice(0, 10);
  const file = path.join(DIR, `snapshot-${day}.json`);
  await writeFile(file, JSON.stringify(snapshot, null, 2), "utf8");
  await writeFile(path.join(DIR, "latest.json"), JSON.stringify(snapshot), "utf8");
  return file;
}

async function prune() {
  try {
    const files = (await readdir(DIR)).filter((f) => f.startsWith("snapshot-")).sort();
    for (const f of files.slice(0, Math.max(0, files.length - KEEP_DAYS))) {
      await unlink(path.join(DIR, f)).catch(() => {});
    }
  } catch {
    /* directory may not exist yet */
  }
}

/**
 * Merge new data over whatever is already on disk.
 *
 * A source that is throttled or blocked on one run should not blank a column
 * that was filled successfully earlier the same day, so a snapshot write keeps
 * the newest known value for every currency a failed feed did not return.
 */
async function mergeWithLatest(fresh) {
  const previous = await readLatest();
  if (!previous || (previous.generatedAt || "").slice(0, 10) !== (fresh.generatedAt || "").slice(0, 10)) {
    return fresh;
  }
  const merged = { ...fresh };
  for (const key of ["unionPay", "google", "sina", "xe", "visa", "mastercard"]) {
    merged[key] = { ...(previous[key] || {}), ...(fresh[key] || {}) };
  }
  // Keep the previous date labels when this run could not refresh them.
  for (const key of ["unionPayDate", "unionPayNote", "visaEnv", "mastercardDate"]) {
    if (!fresh[key] && previous[key]) merged[key] = previous[key];
  }
  return merged;
}

/**
 * Retry the feeds that produced nothing, for up to `budgetMs`, before giving up.
 *
 * Mastercard blocks fast sweeps with a 403 that can outlast a single run. Rather
 * than lose the column for the day, wait out the cooldown and try again inside
 * the same 17:00-18:00 window.
 */
async function fillGaps(initial, deadline) {
  let snapshot = initial;
  const pending = RETRY_SOURCES.filter((key) => Object.keys(snapshot[key] || {}).length === 0);
  if (!pending.length) return snapshot;

  console.log(`[snapshot] retrying empty feeds: ${pending.join(", ")}`);
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const waitMs = Math.min(RETRY_DELAY_MS[attempt - 1] || RETRY_DELAY_MS.at(-1), deadline - Date.now());
    if (waitMs <= 0) break;
    console.log(`[snapshot] wait ${Math.round(waitMs / 1000)}s before retry ${attempt}`);
    await new Promise((r) => setTimeout(r, waitMs));
    if (Date.now() >= deadline) break;

    const stillPending = RETRY_SOURCES.filter((key) => Object.keys(snapshot[key] || {}).length === 0);
    if (!stillPending.length) break;

    const again = await collect();
    // Only adopt the feeds we are retrying; the others already succeeded.
    const patch = { ...snapshot };
    for (const key of stillPending) {
      const fresh = again[key] || {};
      if (Object.keys(fresh).length) {
        patch[key] = fresh;
        console.log(`[snapshot] retry ${attempt} recovered ${key}: ${Object.keys(fresh).length}`);
      }
    }
    snapshot = patch;
  }
  return snapshot;
}

let running = null;
async function refresh() {
  if (running) return running;
  running = (async () => {
    const started = Date.now();
    const deadline = started + Math.max(5 * 60_000, Number(process.env.SNAPSHOT_BUDGET_MS || BUDGET_MS));

    const collected = await collect();
    let snapshot = buildSnapshot(collected);

    // Wait out throttle windows for feeds that came back empty, as long as the
    // hourly budget allows.
    snapshot = await fillGaps(snapshot, deadline);
    snapshot = await mergeWithLatest(snapshot);

    const file = await save(snapshot);
    await prune();
    console.log(
      `[snapshot] wrote ${file} in ${((Date.now() - started) / 1000).toFixed(0)}s ` +
        `(unionpay=${Object.keys(snapshot.unionPay).length} ` +
        `google=${Object.keys(snapshot.google).length} sina=${Object.keys(snapshot.sina).length} ` +
        `xe=${Object.keys(snapshot.xe).length} visa=${Object.keys(snapshot.visa).length} ` +
        `mc=${Object.keys(snapshot.mastercard).length} jcb=${Object.keys(snapshot.jcb || {}).length} | ` +
        `sources: up=${snapshot.unionPaySource} visa=${snapshot.visaSource} mc=${snapshot.mastercardSource} jcb=${snapshot.jcbSource})`,
    );
    return snapshot;
  })().finally(() => {
    running = null;
  });
  return running;
}

async function readLatest() {
  const file = path.join(DIR, "latest.json");
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);

  if (url.pathname === "/api/snapshot/health") {
    const latest = await readLatest();
    json(res, 200, {
      ok: true,
      service: "snapshot",
      dir: DIR,
      latest: latest ? { generatedAt: latest.generatedAt, unionPay: Object.keys(latest.unionPay || {}).length } : null,
    });
    return;
  }

  if (url.pathname === "/api/snapshot") {
    const latest = await readLatest();
    if (!latest) {
      json(res, 404, { ok: false, error: "no snapshot yet" });
      return;
    }
    json(res, 200, latest);
    return;
  }

  if (url.pathname === "/api/snapshot/refresh") {
    // Guard with a shared secret so the endpoint cannot be used to hammer upstreams.
    const token = url.searchParams.get("token") || req.headers["x-snapshot-token"] || "";
    const expected = process.env.SNAPSHOT_TOKEN || "";
    if (expected && token !== expected) {
      json(res, 403, { ok: false, error: "bad token" });
      return;
    }
    // A full sweep is paced at ~11s per currency for Google/XE, so it can run for
    // half an hour. Answer immediately and let it finish in the background; the
    // caller polls /api/snapshot/status (or simply reads /api/snapshot later).
    if (running) {
      json(res, 202, { ok: true, started: false, running: true, note: "a sweep is already in progress" });
      return;
    }
    refresh().catch((error) => console.error("[snapshot] refresh failed:", error?.message || error));
    json(res, 202, { ok: true, started: true, running: true });
    return;
  }

  if (url.pathname === "/api/snapshot/status") {
    const latest = await readLatest();
    json(res, 200, {
      ok: true,
      running: Boolean(running),
      latest: latest ? { generatedAt: latest.generatedAt } : null,
    });
    return;
  }

  json(res, 404, { ok: false, error: "not found" });
});

server.listen(PORT, process.env.RELAY_HOST || "127.0.0.1", () => {
  console.log(`[snapshot] listening on http://${process.env.RELAY_HOST || "127.0.0.1"}:${PORT}`);
  console.log(`[snapshot] dir=${DIR} codes=${ALL_CODES.length} keep=${KEEP_DAYS}d`);
});
