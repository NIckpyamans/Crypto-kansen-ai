// Advice quality per market context. Every REGIE advice is recorded together
// with the market regime and score bucket; after the 4h horizon it is scored
// net of 0.5% round-trip costs against the latest quote. Pure observation.
export const CONTEXT_HORIZON_MS = 4 * 3600000;
export const CONTEXT_COST_PCT = 0.5;
export const CONTEXT_MAX_PENDING = 150;
export const CONTEXT_REPEAT_MS = 4 * 3600000;
const REGIMES = new Set(["risk-on", "neutral", "risk-off", "unknown"]);
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clean = (value, limit = 40) => String(value ?? "").trim().slice(0, limit) || null;
const scoreBucket = (score) => !isNum(score) ? "onbekend" : score >= 65 ? "hoog (65+)" : score >= 45 ? "midden (45-64)" : "laag (<45)";

function empty() {
  return { version: 1, updatedAt: null, pending: [], last: {}, stats: {} };
}

function bucket(stats, key) {
  stats[key] ||= { n: 0, hits: 0, sumNetPct: 0, target: 0, invalidation: 0 };
  return stats[key];
}

export function normalizeContextScoreboard(value) {
  const base = empty();
  if (!value || typeof value !== "object") return base;
  base.updatedAt = isNum(value.updatedAt) ? value.updatedAt : null;
  base.pending = (Array.isArray(value.pending) ? value.pending : []).filter((item) => item && isNum(item.at) && isNum(item.price) && item.price > 0 && clean(item.symbol))
    .map((item) => ({ symbol: clean(item.symbol, 15).toUpperCase(), key: clean(item.key) || "wacht", verdict: clean(item.verdict) || "WACHT",
      scoreBucket: clean(item.scoreBucket, 20) || "onbekend", regime: REGIMES.has(item.regime) ? item.regime : "unknown",
      price: item.price, at: item.at })).slice(-CONTEXT_MAX_PENDING);
  for (const [key, at] of Object.entries(value.last && typeof value.last === "object" ? value.last : {})) if (isNum(at)) base.last[key] = at;
  for (const [key, row] of Object.entries(value.stats && typeof value.stats === "object" ? value.stats : {})) {
    if (!row || typeof row !== "object") continue;
    base.stats[key] = { n: Math.max(0, Number(row.n) || 0), hits: Math.max(0, Number(row.hits) || 0),
      sumNetPct: Number(row.sumNetPct) || 0, target: Math.max(0, Number(row.target) || 0), invalidation: Math.max(0, Number(row.invalidation) || 0) };
  }
  return base;
}

function quoteMid(quotes, symbol) {
  const quote = quotes?.get ? quotes.get(symbol) : quotes?.[symbol];
  if (quote) {
    const bid = Number(quote.bid), ask = Number(quote.ask), mid = Number(quote.mid), price = Number(quote.price);
    if (bid > 0 && ask > 0) return (bid + ask) / 2;
    if (mid > 0) return mid;
    if (price > 0) return price;
  }
  const n = Number(quote);
  return n > 0 ? n : null;
}

export function updateContextScoreboard(previous, { advice = null, regime = "unknown", quotes = new Map(), now = Date.now() } = {}) {
  const base = normalizeContextScoreboard(previous);
  const pending = base.pending.map((item) => ({ ...item }));
  const stats = structuredClone(base.stats);
  const last = { ...base.last };
  let changed = false, added = 0, resolved = 0;
  const remaining = [];
  for (const item of pending) {
    if (now < item.at + CONTEXT_HORIZON_MS) { remaining.push(item); continue; }
    const exit = quoteMid(quotes, item.symbol);
    if (exit === null) { remaining.push(item); continue; }
    const direction = item.verdict === "VERKOOP" ? -1 : 1;
    const rawPct = ((exit / item.price) - 1) * 100 * direction;
    const netPct = rawPct - CONTEXT_COST_PCT;
    for (const key of [`advice|${item.regime}|${item.verdict}`, `score|${item.regime}|${item.scoreBucket}`, `regime|${item.regime}`]) {
      const row = bucket(stats, key);
      row.n += 1; row.sumNetPct += netPct; if (netPct > 0) row.hits += 1;
    }
    resolved += 1; changed = true;
  }
  const snapshot = advice?.advisor || advice;
  const symbol = clean(snapshot?.symbol, 15)?.toUpperCase() || null;
  const price = symbol ? quoteMid(quotes, symbol) : null;
  const verdict = clean(snapshot?.verdict) || "WACHT";
  if (symbol && price && ["KOOP", "KOOPKANDIDAAT", "VERKOOP"].includes(verdict)) {
    const context = REGIMES.has(regime) ? regime : "unknown";
    const key = `advice|${symbol}`;
    if (!last[key] || now - last[key] >= CONTEXT_REPEAT_MS) {
      remaining.push({ symbol, key: "regie", verdict, scoreBucket: scoreBucket(snapshot?.score), regime: context, price, at: now });
      last[key] = now; added += 1; changed = true;
    }
  }
  const next = { version: 1, updatedAt: changed ? now : base.updatedAt, pending: remaining.slice(-CONTEXT_MAX_PENDING), last, stats };
  return { scoreboard: next, changed, added, resolved };
}

export function summarizeContextScoreboard(value, { now = Date.now() } = {}) {
  const base = normalizeContextScoreboard(value);
  const rows = Object.entries(base.stats).map(([key, row]) => ({
    key, n: row.n, hits: row.hits, hitRatePct: row.n ? round((row.hits / row.n) * 100, 1) : null,
    avgNetPct: row.n ? round(row.sumNetPct / row.n, 2) : null
  })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
  return { updatedAt: base.updatedAt, pending: base.pending.length, horizonMs: CONTEXT_HORIZON_MS, costPct: CONTEXT_COST_PCT,
    rows, note: "Kwaliteit per marktregime en adviesscore. Netto na 0,5% retourkosten, gemeten na 4 uur." };
}
