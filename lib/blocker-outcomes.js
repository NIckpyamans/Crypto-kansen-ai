// Meet de waarde van elke instapblokkade: legt per reden en munt de koers vast
// en vergelijkt die na 1, 4 en 24 uur. Een gedaalde koers betekent voorkomen
// verlies; een gestegen koers betekent gemiste winst. Voor 24 uur meeten we ook
// de hoogste stijging, grootste daling en of doel of stop eerst werd geraakt.
// Alleen observatie: dit plaatst nooit een order en wijzigt geen instapregel.
import { classifyCandidateBlocker, ENTRY_BLOCKER_LABELS } from "./entry-blockers.js";

export const BLOCKER_OUTCOME_VERSION = 2;
export const BLOCKER_OUTCOME_HORIZONS = Object.freeze([
  Object.freeze({ key: "1h", ms: 3600000, label: "1 uur" }),
  Object.freeze({ key: "4h", ms: 4 * 3600000, label: "4 uur" }),
  Object.freeze({ key: "24h", ms: 24 * 3600000, label: "24 uur" })
]);
export const BLOCKER_OUTCOME_COST_PCT = 0.5;
export const BLOCKER_OUTCOME_PATH_TARGET_PCT = 5;
export const BLOCKER_OUTCOME_PATH_STOP_PCT = 0.9;
export const BLOCKER_OUTCOME_MAX_PENDING = 120;
export const BLOCKER_OUTCOME_REPEAT_MS = 4 * 3600000;
export const BLOCKER_OUTCOME_EXPIRE_MS = 36 * 3600000;
export const BLOCKER_OUTCOME_MAX_FETCH = 24;
export const BLOCKER_OUTCOME_CANDLE_LIMIT = 500;

const DAY_MS = 24 * 3600000;
const CANDLE_MS = 5 * 60 * 1000;
const BITVAVO = "https://api.bitvavo.com/v2";
const CODE = /^[a-z0-9-]{1,48}$/;
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const HORIZON_KEYS = new Set(BLOCKER_OUTCOME_HORIZONS.map((horizon) => horizon.key));
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const count = (value, max = Infinity) => Math.min(max, Math.max(0, Math.floor(Number(value) || 0)));
const labelFor = (code) => ENTRY_BLOCKER_LABELS[code] || code.replace(/-/g, " ");
const emptyBucket = () => ({ n: 0, sumReturnPct: 0, sumNetPct: 0, avoided: 0, missed: 0,
  pathN: 0, pathMissing: 0, sumMaxRisePct: 0, sumMaxDropPct: 0,
  targetFirst: 0, stopFirst: 0, bothFirst: 0, noHit: 0 });

function cleanBucket(bucket) {
  const n = count(bucket?.n);
  if (!n) return null;
  const pathN = count(bucket.pathN, n);
  return { n, sumReturnPct: isNum(Number(bucket.sumReturnPct)) ? Number(bucket.sumReturnPct) : 0,
    sumNetPct: isNum(Number(bucket.sumNetPct)) ? Number(bucket.sumNetPct) : 0,
    avoided: count(bucket.avoided, n), missed: count(bucket.missed, n),
    pathN, pathMissing: count(bucket.pathMissing, n - pathN),
    sumMaxRisePct: isNum(Number(bucket.sumMaxRisePct)) ? Number(bucket.sumMaxRisePct) : 0,
    sumMaxDropPct: isNum(Number(bucket.sumMaxDropPct)) ? Number(bucket.sumMaxDropPct) : 0,
    targetFirst: count(bucket.targetFirst, pathN), stopFirst: count(bucket.stopFirst, pathN),
    bothFirst: count(bucket.bothFirst, pathN), noHit: count(bucket.noHit, pathN) };
}

const cleanReturns = (source) => {
  const out = {};
  for (const horizon of BLOCKER_OUTCOME_HORIZONS) {
    const value = Number(source?.[horizon.key]);
    if (isNum(value)) out[horizon.key] = value;
  }
  return out;
};

export function normalizeBlockerOutcomes(value) {
  const base = { version: BLOCKER_OUTCOME_VERSION, updatedAt: null, pending: [], stats: {}, last: {} };
  if (!value || typeof value !== "object") return base;
  base.updatedAt = isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null;
  base.pending = (Array.isArray(value.pending) ? value.pending : []).map((item) => {
    if (!item || typeof item !== "object") return null;
    const code = String(item.code || "");
    const symbol = String(item.symbol || "").toUpperCase();
    const price = Number(item.price), at = Number(item.at);
    if (!CODE.test(code) || !SYMBOL.test(symbol) || !(price > 0) || !isNum(at)) return null;
    return { code, symbol, price: round(price, 8), at, returns: cleanReturns(item.returns) };
  }).filter(Boolean).slice(-BLOCKER_OUTCOME_MAX_PENDING);
  for (const [code, horizons] of Object.entries(value.stats && typeof value.stats === "object" ? value.stats : {})) {
    if (!CODE.test(code) || !horizons || typeof horizons !== "object") continue;
    for (const [key, bucket] of Object.entries(horizons)) {
      if (!HORIZON_KEYS.has(key)) continue;
      const clean = cleanBucket(bucket);
      if (!clean) continue;
      base.stats[code] ||= {};
      base.stats[code][key] = clean;
    }
  }
  for (const [signature, at] of Object.entries(value.last && typeof value.last === "object" ? value.last : {})) {
    if (typeof signature === "string" && isNum(Number(at))) base.last[signature] = Number(at);
  }
  return base;
}

function quoteMid(quotes, symbol) {
  const quote = quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  if (!quote || quote.stale) return null;
  const bid = Number(quote.bid), ask = Number(quote.ask);
  if (isNum(Number(quote.mid)) && Number(quote.mid) > 0) return Number(quote.mid);
  if (isNum(Number(quote.price)) && Number(quote.price) > 0) return Number(quote.price);
  return bid > 0 && ask >= bid ? (bid + ask) / 2 : null;
}

function addOutcome(stats, item, horizonKey, returnPct) {
  const bucket = (stats[item.code] ||= {})[horizonKey] ||= emptyBucket();
  const net = returnPct - BLOCKER_OUTCOME_COST_PCT;
  bucket.n += 1;
  bucket.sumReturnPct = round(bucket.sumReturnPct + returnPct, 4);
  bucket.sumNetPct = round(bucket.sumNetPct + net, 4);
  if (returnPct < 0) bucket.avoided += 1;
  else if (returnPct > 0) bucket.missed += 1;
}

function addPathOutcome(stats, item, path) {
  const bucket = stats[item.code]?.["24h"];
  if (!bucket) return;
  if (!path) { bucket.pathMissing += 1; return; }
  bucket.pathN += 1;
  bucket.sumMaxRisePct = round(bucket.sumMaxRisePct + path.maxRisePct, 4);
  bucket.sumMaxDropPct = round(bucket.sumMaxDropPct + path.maxDropPct, 4);
  if (path.firstHit === "target") bucket.targetFirst += 1;
  else if (path.firstHit === "stop") bucket.stopFirst += 1;
  else if (path.firstHit === "both") bucket.bothFirst += 1;
  else bucket.noHit += 1;
}

function cleanPathRow(row) {
  if (Array.isArray(row)) {
    const timestamp = Number(row[0]), high = Number(row[2]), low = Number(row[3]);
    return isNum(timestamp) && high > 0 && low > 0 && high >= low ? { timestamp, high, low } : null;
  }
  if (row && typeof row === "object") {
    const timestamp = Number(row.timestamp), high = Number(row.high), low = Number(row.low);
    return isNum(timestamp) && high > 0 && low > 0 && high >= low ? { timestamp, high, low } : null;
  }
  return null;
}

// Uses full 5-minute candles that lie inside the 24 hours after the block.
// The first candle starts at or after the block time, so no pre-block price is used.
function pathFromCandles(item, blockerCandles) {
  const rows = blockerCandles && typeof blockerCandles === "object" ? blockerCandles[item.symbol] : null;
  if (!Array.isArray(rows) || !rows.length) return null;
  const end = item.at + DAY_MS;
  const bars = rows.map(cleanPathRow).filter((bar) => bar && bar.timestamp >= item.at && bar.timestamp + CANDLE_MS <= end)
    .sort((a, b) => a.timestamp - b.timestamp);
  if (!bars.length) return null;
  let maxHigh = -Infinity, minLow = Infinity;
  for (const bar of bars) { if (bar.high > maxHigh) maxHigh = bar.high; if (bar.low < minLow) minLow = bar.low; }
  const target = item.price * (1 + BLOCKER_OUTCOME_PATH_TARGET_PCT / 100);
  const stop = item.price * (1 - BLOCKER_OUTCOME_PATH_STOP_PCT / 100);
  let firstHit = "none";
  for (const bar of bars) {
    const hitTarget = bar.high >= target, hitStop = bar.low <= stop;
    if (hitTarget && hitStop) { firstHit = "both"; break; }
    if (hitTarget) { firstHit = "target"; break; }
    if (hitStop) { firstHit = "stop"; break; }
  }
  return { maxRisePct: round((maxHigh / item.price - 1) * 100, 4),
    maxDropPct: round((minLow / item.price - 1) * 100, 4), firstHit, candles: bars.length };
}

// A block is only a missed entry when the paperbot had a free slot and could
// have bought. Scan-level pauses and an open position are not counted.
function currentBlocks(market = {}, state = {}, { published = false, publishFailed = false } = {}) {
  if (published || state.position || state.pending || state.paused || publishFailed) return [];
  if (state.awaitingScheduler || state.cadence?.ready === false) return [];
  if ((market.health?.entryReady ?? market.health?.ok) === false) return [];
  const candidates = Array.isArray(market.candidates) ? market.candidates : [];
  const out = [];
  if (!candidates.length) {
    const quote = quoteMid(market.quotes, "BTC");
    if (quote !== null) out.push({ code: "no-candidates", symbol: "BTC", price: quote });
    return out;
  }
  for (const candidate of candidates) {
    const code = classifyCandidateBlocker(candidate, market, state.cash);
    if (!code) continue;
    const symbol = String(candidate?.symbol || "").toUpperCase();
    if (!SYMBOL.test(symbol)) continue;
    const price = Number(candidate?.quote?.mid) > 0 ? Number(candidate.quote.mid)
      : quoteMid(market.quotes, symbol);
    if (price > 0) out.push({ code, symbol, price: round(price, 8) });
  }
  return out;
}

// Symbols whose 24-hour path is due and has not been recorded yet. Bounded so
// one scan never fans out into an unlimited number of public candle requests.
export function blockerOutcomeCandleSymbols(value, now = Date.now()) {
  const base = normalizeBlockerOutcomes(value);
  const due = base.pending.filter((item) => item.returns["24h"] === undefined &&
    now >= item.at + DAY_MS && now - item.at <= BLOCKER_OUTCOME_EXPIRE_MS).map((item) => item.symbol);
  return [...new Set(due)].slice(0, BLOCKER_OUTCOME_MAX_FETCH);
}

async function fetchJson(url, fetcher, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, { signal: controller.signal,
      headers: { Accept: "application/json", "User-Agent": "crypto-kansen-ai/2.0" } });
    if (!response?.ok) throw Error(`http_${response?.status ?? "error"}`);
    return await response.json();
  } finally { clearTimeout(timer); }
}

// Optional public candle input for the path measurement. Failures are silent:
// the return measurement still resolves, and the path is counted as missing.
export async function fetchBlockerOutcomeCandles(symbols, { fetcher = fetch, timeoutMs = 8000 } = {}) {
  const list = [...new Set((Array.isArray(symbols) ? symbols : []).map((symbol) => String(symbol || "").toUpperCase())
    .filter((symbol) => SYMBOL.test(symbol)))].slice(0, BLOCKER_OUTCOME_MAX_FETCH);
  const out = {};
  await Promise.all(list.map(async (symbol) => {
    try {
      const data = await fetchJson(`${BITVAVO}/${symbol}-EUR/candles?interval=5m&limit=${BLOCKER_OUTCOME_CANDLE_LIMIT}`,
        fetcher, timeoutMs);
      if (Array.isArray(data)) out[symbol] = data;
    } catch { /* observation data is optional */ }
  }));
  return out;
}

export function updateBlockerOutcomes(previous, { market = {}, state = {}, now = Date.now(),
  published = false, publishFailed = false, blockerCandles = null } = {}) {
  const base = normalizeBlockerOutcomes(previous);
  const candles = blockerCandles ?? market?.blockerCandles ?? null;
  const pending = base.pending.map((item) => ({ ...item, returns: { ...item.returns } }));
  const stats = structuredClone(base.stats);
  const last = { ...base.last };
  let changed = false, added = 0, resolved = 0;
  const remaining = [];
  for (const item of pending) {
    const exit = quoteMid(market?.quotes, item.symbol);
    let itemChanged = false;
    for (const horizon of BLOCKER_OUTCOME_HORIZONS) {
      if (item.returns[horizon.key] !== undefined || now < item.at + horizon.ms || exit === null) continue;
      const returnPct = round((exit / item.price - 1) * 100, 4);
      addOutcome(stats, item, horizon.key, returnPct);
      if (horizon.key === "24h") addPathOutcome(stats, item, pathFromCandles(item, candles));
      item.returns[horizon.key] = returnPct;
      itemChanged = true; resolved += 1;
    }
    if (itemChanged) changed = true;
    const complete = BLOCKER_OUTCOME_HORIZONS.every((horizon) => item.returns[horizon.key] !== undefined);
    if (complete) { changed = true; continue; }
    if (now - item.at > BLOCKER_OUTCOME_EXPIRE_MS) { changed = true; continue; }
    remaining.push(item);
  }
  for (const block of currentBlocks(market, state, { published, publishFailed })) {
    if (remaining.length >= BLOCKER_OUTCOME_MAX_PENDING) break;
    const signature = `${block.code}|${block.symbol}`;
    if (isNum(last[signature]) && now - last[signature] < BLOCKER_OUTCOME_REPEAT_MS) continue;
    last[signature] = now;
    remaining.push({ ...block, at: now, returns: {} });
    added += 1; changed = true;
  }
  const keptLast = Object.fromEntries(Object.entries(last).sort((a, b) => b[1] - a[1]).slice(0, 200));
  return {
    blockerOutcomes: { version: BLOCKER_OUTCOME_VERSION, updatedAt: changed ? now : base.updatedAt,
      pending: remaining.slice(-BLOCKER_OUTCOME_MAX_PENDING), stats, last: keptLast },
    changed, added, resolved
  };
}

function summarizeBucket(bucket) {
  if (!bucket?.n) return null;
  const mean = round(bucket.sumReturnPct / bucket.n, 2);
  const meanNet = round(bucket.sumNetPct / bucket.n, 2);
  const out = { n: bucket.n, meanPct: mean, meanNetPct: meanNet,
    avoided: bucket.avoided, missed: bucket.missed,
    avoidedPct: round((bucket.avoided / bucket.n) * 100, 1),
    verdict: mean < -0.05 ? "vermijdt verlies" : mean > 0.05 ? "mist winst" : "neutraal" };
  if (bucket.pathN || bucket.pathMissing) {
    const pathN = bucket.pathN || 0;
    out.path = { n: pathN, missing: bucket.pathMissing || 0,
      avgMaxRisePct: pathN ? round(bucket.sumMaxRisePct / pathN, 2) : null,
      avgMaxDropPct: pathN ? round(bucket.sumMaxDropPct / pathN, 2) : null,
      targetFirst: bucket.targetFirst, stopFirst: bucket.stopFirst,
      bothFirst: bucket.bothFirst, noHit: bucket.noHit,
      targetFirstPct: pathN ? round((bucket.targetFirst / pathN) * 100, 1) : null,
      stopFirstPct: pathN ? round((bucket.stopFirst / pathN) * 100, 1) : null };
  }
  return out;
}

export function summarizeBlockerOutcomes(value, limit = 8) {
  const base = normalizeBlockerOutcomes(value);
  const items = Object.entries(base.stats).map(([code, horizons]) => {
    const summary = Object.fromEntries(BLOCKER_OUTCOME_HORIZONS.map((horizon) => [horizon.key, summarizeBucket(horizons[horizon.key])]));
    const usable = BLOCKER_OUTCOME_HORIZONS.map((horizon) => summary[horizon.key]).filter(Boolean);
    const meanNetPct = usable.length ? round(usable.reduce((sum, cell) => sum + cell.meanNetPct, 0) / usable.length, 2) : null;
    const n = usable.reduce((sum, cell) => sum + cell.n, 0);
    return { code, label: labelFor(code), n, meanNetPct, horizons: summary,
      verdict: meanNetPct === null ? "nog geen uitslag" : meanNetPct < -0.05 ? "vermijdt verlies" : meanNetPct > 0.05 ? "mist winst" : "neutraal" };
  }).sort((a, b) => Math.abs(b.meanNetPct || 0) - Math.abs(a.meanNetPct || 0) || b.n - a.n).slice(0, limit);
  return {
    version: BLOCKER_OUTCOME_VERSION, updatedAt: base.updatedAt, pending: base.pending.length,
    horizons: BLOCKER_OUTCOME_HORIZONS.map(({ key, label }) => ({ key, label })),
    costPct: BLOCKER_OUTCOME_COST_PCT,
    pathTargetPct: BLOCKER_OUTCOME_PATH_TARGET_PCT, pathStopPct: BLOCKER_OUTCOME_PATH_STOP_PCT,
    pathCandleMinutes: CANDLE_MS / 60000, items,
    note: "Geblokkeerde instap gevolgd na 1, 4 en 24 uur. Negatief netto = voorkomen verlies; positief netto = gemiste winst, na 0,5% retourkosten. De 24u-padmeting gebruikt openbare 5m-kaarsen voor de hoogste stijging, de grootste daling en of doel (+5%) of stop (−0,9%) eerst werd geraakt."
  };
}
