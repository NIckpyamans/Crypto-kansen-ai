// Houdt bij waar REGIE en de paperbot het oneens zijn en scoort later welke
// van de twee gelijk kreeg. Alleen-lezen adviesobservatie: er wordt nooit een
// order geplaatst en het officiële papierregister verandert niet.
export const DISAGREEMENT_VERSION = 1;
export const DISAGREEMENT_HORIZON_MS = 4 * 3600000;
export const DISAGREEMENT_REPEAT_MS = 4 * 3600000;
export const DISAGREEMENT_MAX_PENDING = 80;
export const DISAGREEMENT_MAX_RESOLVED = 60;
// Een richting telt pas als juist wanneer de koers meer dan de geschatte
// retourkosten (0,5%) de voorspelde kant op beweegt.
export const DISAGREEMENT_EDGE_PCT = 0.5;

const SYMBOL = /^[A-Z0-9]{2,15}$/;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const DIRECTIONS = new Set(["up", "down"]);

function quoteMid(quotes, symbol) {
  const quote = quotes instanceof Map ? quotes.get(symbol) : quotes?.[symbol];
  if (!quote || quote.stale) return null;
  const bid = Number(quote.bid), ask = Number(quote.ask);
  const mid = Number(quote.mid) > 0 ? Number(quote.mid)
    : Number(quote.price) > 0 ? Number(quote.price)
      : isNum(bid) && bid > 0 && isNum(ask) && ask >= bid ? (bid + ask) / 2 : null;
  return mid !== null && mid > 0 ? round(mid, 8) : null;
}

export function normalizeDisagreements(value) {
  const base = { version: DISAGREEMENT_VERSION, updatedAt: null, last: {}, pending: [], resolved: [] };
  if (!value || typeof value !== "object") return base;
  base.updatedAt = isNum(Number(value.updatedAt)) ? Number(value.updatedAt) : null;
  for (const [signature, at] of Object.entries(value.last && typeof value.last === "object" ? value.last : {})) {
    if (typeof signature === "string" && isNum(Number(at))) base.last[signature] = Number(at);
  }
  const clean = (item) => {
    if (!item || typeof item !== "object") return null;
    const symbol = String(item.symbol || "").toUpperCase();
    const direction = item.direction;
    const price = Number(item.price), at = Number(item.at);
    if (!SYMBOL.test(symbol) || !DIRECTIONS.has(direction) || !(price > 0) || !isNum(at)) return null;
    const out = { symbol, direction, regieVerdict: String(item.regieVerdict || "REGIE").slice(0, 24),
      paperAction: String(item.paperAction || "paperbot").slice(0, 80), price, at };
    if (isNum(Number(item.returnPct))) out.returnPct = round(Number(item.returnPct), 4);
    if (item.winner === "regie" || item.winner === "paperbot" || item.winner === "draw") out.winner = item.winner;
    if (isNum(Number(item.resolvedAt))) out.resolvedAt = Number(item.resolvedAt);
    return out;
  };
  base.pending = (Array.isArray(value.pending) ? value.pending : []).map(clean).filter(Boolean).slice(-DISAGREEMENT_MAX_PENDING);
  base.resolved = (Array.isArray(value.resolved) ? value.resolved : []).map(clean).filter(Boolean).slice(-DISAGREEMENT_MAX_RESOLVED);
  return base;
}

function winnerFor(direction, returnPct) {
  if (direction === "up") {
    if (returnPct > DISAGREEMENT_EDGE_PCT) return "regie";
    if (returnPct < -DISAGREEMENT_EDGE_PCT) return "paperbot";
    return "draw";
  }
  if (returnPct < -DISAGREEMENT_EDGE_PCT) return "regie";
  if (returnPct > DISAGREEMENT_EDGE_PCT) return "paperbot";
  return "draw";
}

// Leest de al bestaande adviesverschillen (advice.disagreements), legt ze vast
// en werkt openstaande verschillen na vier uur bij met de actuele middenprijs.
export function updateDisagreements(previous, { advice = null, quotes = new Map(), now = Date.now() } = {}) {
  const base = normalizeDisagreements(previous);
  const pending = base.pending.map((item) => ({ ...item }));
  const resolved = [...base.resolved];
  const last = { ...base.last };
  let changed = false, added = 0, scored = 0;
  const remaining = [];

  for (const item of pending) {
    if (now - item.at < DISAGREEMENT_HORIZON_MS) { remaining.push(item); continue; }
    const exit = quoteMid(quotes, item.symbol);
    if (exit === null) {
      if (now - item.at > 36 * 3600000) { changed = true; continue; }
      remaining.push(item); continue;
    }
    const returnPct = round((exit / item.price - 1) * 100, 4);
    const winner = winnerFor(item.direction, returnPct);
    const scoredItem = { ...item, returnPct, winner, resolvedAt: now };
    resolved.push(scoredItem);
    scored += 1; changed = true;
  }

  const rows = Array.isArray(advice?.disagreements) ? advice.disagreements : [];
  for (const row of rows) {
    const symbol = String(row?.symbol || "").toUpperCase();
    if (!SYMBOL.test(symbol)) continue;
    const verdict = String(row?.advice || "").toUpperCase();
    const side = row?.side === "sell" ? "sell" : "buy";
    const direction = side === "sell" && verdict === "VERKOOP" ? "down"
      : side === "buy" && ["KOOP", "KOOPKANDIDAAT", "VOLGEN"].includes(verdict) ? "up" : null;
    if (!direction) continue;
    const signature = `advice|${symbol}|${direction}|${String(row.paperbot || "")}`;
    if (isNum(last[signature]) && now - last[signature] < DISAGREEMENT_REPEAT_MS) continue;
    if (remaining.length >= DISAGREEMENT_MAX_PENDING) break;
    const price = quoteMid(quotes, symbol);
    if (price === null) continue;
    last[signature] = now;
    remaining.push({ symbol, direction, regieVerdict: verdict, paperAction: String(row.paperbot || "paperbot").slice(0, 80), price, at: now });
    added += 1; changed = true;
  }

  const keptLast = Object.fromEntries(Object.entries(last).sort((a, b) => b[1] - a[1]).slice(0, 200));
  return {
    disagreements: {
      version: DISAGREEMENT_VERSION, updatedAt: changed ? now : base.updatedAt,
      last: keptLast, pending: remaining.slice(-DISAGREEMENT_MAX_PENDING),
      resolved: resolved.slice(-DISAGREEMENT_MAX_RESOLVED)
    },
    changed, added, scored
  };
}

export function summarizeDisagreements(value, { now = Date.now() } = {}) {
  const base = normalizeDisagreements(value);
  const counted = { regie: 0, paperbot: 0, draw: 0 };
  let moveSum = 0, regieReturnSum = 0, n = 0;
  for (const item of base.resolved) {
    if (!item.winner) continue;
    counted[item.winner] += 1;
    if (isNum(item.returnPct)) {
      moveSum += item.returnPct;
      regieReturnSum += (item.direction === "down" ? -item.returnPct : item.returnPct) - (2 * 0.25);
      n += 1;
    }
  }
  const total = counted.regie + counted.paperbot + counted.draw;
  return {
    version: DISAGREEMENT_VERSION, updatedAt: base.updatedAt,
    pending: base.pending.length, resolved: total,
    regieRight: counted.regie, paperbotRight: counted.paperbot, draws: counted.draw,
    regieHitRatePct: counted.regie + counted.paperbot > 0 ? round((counted.regie / (counted.regie + counted.paperbot)) * 100, 1) : null,
    avgMovePct: n ? round(moveSum / n, 3) : null,
    avgRegieReturnPct: n ? round(regieReturnSum / n, 3) : null,
    waitForHours: Math.round(DISAGREEMENT_HORIZON_MS / 3600000),
    edgePct: DISAGREEMENT_EDGE_PCT,
    open: [...base.pending].reverse().slice(0, 8).map((item) => ({
      ...item, dueAt: item.at + DISAGREEMENT_HORIZON_MS, dueInMs: Math.max(0, item.at + DISAGREEMENT_HORIZON_MS - now)
    })),
    recent: [...base.resolved].reverse().slice(0, 8)
  };
}
