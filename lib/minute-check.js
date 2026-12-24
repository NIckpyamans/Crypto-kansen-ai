// Lichte minuutcontrole voor een open paperpositie of koopzone. Leest alleen
// de publieke Bitvavo-tickers en de compacte status; schrijft nooit het grote
// paperregister. Een geraakte grens vraagt de volledige scan om te draaien.
import { MAX_POSITION_HOURS } from "./config.js";
import { REGIE_MAX_HOLD_MS } from "./regie-portfolio.js";

const BITVAVO = "https://api.bitvavo.com/v2";
const FRESH_MS = 90000;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const positive = (value) => isNum(Number(value)) && Number(value) > 0 ? Number(value) : null;

export function regieWatchFor(positions = []) {
  return (Array.isArray(positions) ? positions : []).map((position) => {
    if (!position || typeof position !== "object") return null;
    const symbol = String(position.symbol || "").toUpperCase();
    if (!/^[A-Z0-9]{2,15}$/.test(symbol)) return null;
    return { symbol, stop: positive(position.stop), target: positive(position.target), openedAt: positive(position.openedAt) };
  }).filter(Boolean).slice(0, 3);
}

export function buildWatch(state) {
  const position = state?.position && typeof state.position === "object" ? state.position : null;
  const pending = state?.pending && typeof state.pending === "object" ? state.pending : null;
  const liveOpen = Boolean(state?.live?.position?.symbol);
  const rawRegie = Array.isArray(state?.regieWatch) ? state.regieWatch
    : Array.isArray(state?.regieWatch?.positions) ? state.regieWatch.positions : [];
  const regie = regieWatchFor(rawRegie);
  const watch = { paper: null, pending: null, liveOpen, regie };
  if (position?.symbol) {
    watch.paper = {
      symbol: String(position.symbol).toUpperCase(),
      stop: positive(position.stop),
      target: positive(position.target),
      openedAt: positive(position.openedAt)
    };
  }
  if (pending?.symbol) {
    watch.pending = {
      symbol: String(pending.symbol).toUpperCase(),
      entry: positive(pending.entry),
      entryLow: positive(pending.entryLow ?? pending.entry),
      stop: positive(pending.stop),
      expiresAt: positive(pending.expiresAt)
    };
  }
  return watch;
}

export function watchSymbols(watch) {
  if (!watch || typeof watch !== "object") return [];
  return [...new Set([watch.paper?.symbol, watch.pending?.symbol,
    ...(Array.isArray(watch.regie) ? watch.regie.map((item) => item.symbol) : [])]
    .filter(Boolean).map((symbol) => String(symbol).toUpperCase()))];
}

export function evaluateMinuteWatch({ watch = null, quotes = {}, now = Date.now() } = {}) {
  if (!watch) return { trigger: null, checked: 0 };
  if (watch.liveOpen && !watch.paper) {
    return { trigger: "live_exit_pending", symbol: null, reason: "Een echte positie wacht op afwikkeling terwijl de paperpositie gesloten is." };
  }
  let checked = 0;
  if (watch.paper?.symbol) {
    const item = watch.paper;
    const quote = quotes?.[item.symbol] || null;
    const bid = Number(quote?.bid), ask = Number(quote?.ask);
    if (bid > 0 && ask >= bid) {
      checked += 1;
      if (item.stop !== null && bid <= item.stop) {
        return { trigger: "stop", symbol: item.symbol, bid, ask, checked, reason: "Biedprijs raakt de paperstop." };
      }
      if (item.target !== null && bid >= item.target) {
        return { trigger: "target", symbol: item.symbol, bid, ask, checked, reason: "Biedprijs raakt het winstdoel." };
      }
      if (item.openedAt !== null && now - item.openedAt >= MAX_POSITION_HOURS * 3600000) {
        return { trigger: "timeout", symbol: item.symbol, bid, ask, checked, reason: "Maximale houdduur is bereikt." };
      }
    }
  }
  if (watch.pending?.symbol) {
    const item = watch.pending;
    if (item.expiresAt !== null && now >= item.expiresAt) {
      return { trigger: "expired", symbol: item.symbol, reason: "Koopzone is verlopen." };
    }
    const quote = quotes?.[item.symbol] || null;
    const bid = Number(quote?.bid), ask = Number(quote?.ask);
    if (bid > 0 && ask >= bid) {
      checked += 1;
      if (item.stop !== null && (bid <= item.stop || ask <= item.stop)) {
        return { trigger: "pending_invalidated", symbol: item.symbol, bid, ask, checked, reason: "Koers is onder de stop van de koopzone gezakt." };
      }
      if (item.entry !== null && item.entryLow !== null && ask <= item.entry && ask >= item.entryLow) {
        return { trigger: "entry_zone", symbol: item.symbol, bid, ask, checked, reason: "Laatprijs ligt in de koopzone." };
      }
    }
  }
  for (const item of Array.isArray(watch.regie) ? watch.regie : []) {
    const quote = quotes?.[item.symbol] || null;
    const bid = Number(quote?.bid), ask = Number(quote?.ask);
    if (!(bid > 0 && ask >= bid)) continue;
    checked += 1;
    if (item.stop !== null && bid <= item.stop) {
      return { trigger: "regie_stop", symbol: item.symbol, bid, ask, checked, scope: "regie", reason: "Biedprijs raakt de stop van een REGIE-positie." };
    }
    if (item.target !== null && bid >= item.target) {
      return { trigger: "regie_target", symbol: item.symbol, bid, ask, checked, scope: "regie", reason: "Biedprijs raakt het doel van een REGIE-positie." };
    }
    if (item.openedAt !== null && now - item.openedAt >= REGIE_MAX_HOLD_MS) {
      return { trigger: "regie_timeout", symbol: item.symbol, bid, ask, checked, scope: "regie", reason: "Maximale houdduur van een REGIE-positie is bereikt." };
    }
  }
  return { trigger: null, checked };
}

export async function fetchWatchQuotes(symbols, { fetcher = fetch, now = Date.now(), timeoutMs = 3500 } = {}) {
  const wanted = new Set((Array.isArray(symbols) ? symbols : []).map((symbol) => String(symbol).toUpperCase()));
  if (!wanted.size) return { ok: true, quotes: {}, at: now };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(`${BITVAVO}/ticker/24h`, {
      method: "GET", signal: controller.signal,
      headers: { Accept: "application/json", "User-Agent": "crypto-kansen-ai/2.0" }
    });
    if (!response?.ok) return { ok: false, quotes: {}, error: `http_${response?.status || "unknown"}`, at: now };
    const rows = await response.json();
    const list = Array.isArray(rows) ? rows : rows && typeof rows === "object" ? [rows] : [];
    const quotes = {};
    for (const row of list) {
      const market = String(row?.market || "");
      if (!market.endsWith("-EUR")) continue;
      const symbol = market.slice(0, -4).toUpperCase();
      if (!wanted.has(symbol)) continue;
      const bid = Number(row?.bid), ask = Number(row?.ask);
      if (!(bid > 0 && ask >= bid)) continue;
      quotes[symbol] = { symbol, bid, ask, at: now };
    }
    return { ok: true, quotes, at: now };
  } catch (error) {
    return { ok: false, quotes: {}, error: String(error?.message || "quote_unavailable").slice(0, 120), at: now };
  } finally {
    clearTimeout(timer);
  }
}

export async function runMinuteWatch({ watch = null, now = Date.now(), fetcher = fetch } = {}) {
  const symbols = watchSymbols(watch);
  const base = { at: now, symbols, checked: 0, status: "idle", trigger: null, symbol: null, bid: null, ask: null, quoteAgeMs: null };
  if (!symbols.length) {
    const result = evaluateMinuteWatch({ watch, quotes: {}, now });
    const check = { ...base, status: result.trigger ? "trigger" : "idle", trigger: result.trigger || null, symbol: result.symbol || null, reason: result.reason || null };
    return { trigger: result.trigger || null, symbol: result.symbol || null, reason: result.reason || null, check };
  }
  const fetched = await fetchWatchQuotes(symbols, { fetcher, now });
  const evaluated = evaluateMinuteWatch({ watch, quotes: fetched.quotes, now });
  const quote = evaluated.symbol ? fetched.quotes[evaluated.symbol] : null;
  const check = {
    ...base,
    checked: evaluated.checked || 0,
    status: evaluated.trigger ? "trigger" : fetched.ok ? "ok" : "unavailable",
    trigger: evaluated.trigger || null,
    scope: evaluated.scope || null,
    symbol: evaluated.symbol || null,
    bid: quote?.bid ?? null,
    ask: quote?.ask ?? null,
    quoteAgeMs: quote?.at ? now - quote.at : null,
    reason: evaluated.reason || (fetched.ok ? null : fetched.error || "quote_unavailable")
  };
  return { trigger: evaluated.trigger || null, symbol: evaluated.symbol || null,
    scope: evaluated.scope || null, reason: evaluated.reason || null, check, quote: quote || null };
}
