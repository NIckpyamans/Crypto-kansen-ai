// Adviesstabiliteit: houdt per munt de laatste REGIE-adviesstand bij en telt
// alleen echte wisselingen (niet elke poll). Puur rekenwerk, begrensde staat.
export const ADVICE_STABILITY_VERSION = 1;
export const ADVICE_STABILITY_MAX_SYMBOLS = 60;
export const ADVICE_STABILITY_MAX_CHANGES = 120;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const clean = (value, limit = 40) => String(value ?? "").trim().slice(0, limit) || null;
const upper = (value, limit = 32) => clean(value, limit)?.toUpperCase() || null;
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const DAY_MS = 24 * 3600000;

const VERDICT_ALIASES = {
  BUY: "KOOP", KOPEN: "KOOP", KOOP: "KOOP", KOOPKANDIDAAT: "KOOPKANDIDAAT",
  SELL: "VERKOOP", VERKOPEN: "VERKOOP", VERKOOP: "VERKOOP",
  WAIT: "WACHT", WACHTEN: "WACHT", WACHT: "WACHT", HOLD: "WACHT", HOUDEN: "WACHT",
  AVOID: "VERMIJD", VERMIJDEN: "VERMIJD", VERMIJD: "VERMIJD",
  REJECT: "AFWIJZEN", AFWIJZEN: "AFWIJZEN", SKIP: "OVERSLAAN", OVERSLAAN: "OVERSLAAN",
  BLOCKED: "GEBLOKKEERD", GEBLOKKEERD: "GEBLOKKEERD"
};
const VERDICT_RANK = { VERKOOP: 5, KOOP: 4, KOOPKANDIDAAT: 3, VERMIJD: 2, AFWIJZEN: 2, GEBLOKKEERD: 2, OVERSLAAN: 2, WACHT: 1 };
const KNOWN_VERDICTS = new Set(Object.values(VERDICT_ALIASES));

function normalizeVerdict(value) {
  const raw = upper(value);
  if (!raw) return null;
  return VERDICT_ALIASES[raw] || (KNOWN_VERDICTS.has(raw) ? raw : null);
}

function normalizeSide(value) {
  const raw = upper(value, 16);
  if (raw === "SELL" || raw === "VERKOOP") return "sell";
  if (raw === "BUY" || raw === "KOOP") return "buy";
  return "buy";
}

function normalizeSnapshot(row) {
  if (!row || typeof row !== "object") return null;
  const symbol = upper(row.symbol || row.market, 15);
  if (!symbol || !SYMBOL.test(symbol)) return null;
  const verdict = normalizeVerdict(row.verdict ?? row.advice ?? row.action ?? row.signal);
  if (!verdict) return null;
  const rawScore = Number(row.score);
  const at = Number(row.at ?? row.updatedAt);
  return {
    symbol, verdict, side: normalizeSide(row.side ?? row.direction),
    score: isNum(rawScore) ? Math.round(rawScore) : null,
    at: isNum(at) && at > 0 ? at : null
  };
}

function rowsFromAdvice(advice) {
  if (!advice || typeof advice !== "object") return [];
  const direct = [];
  for (const key of ["buyAdvices", "sellAdvices", "items", "rows", "advices"]) {
    if (Array.isArray(advice[key])) direct.push(...advice[key]);
  }
  for (const key of ["sell", "topBuy", "topSell"]) {
    if (advice[key] && typeof advice[key] === "object" && !Array.isArray(advice[key])) direct.push(advice[key]);
  }
  if (!direct.length && !("buyAdvices" in advice) && !("sellAdvices" in advice) && !("inputs" in advice)) {
    const values = advice instanceof Map ? [...advice.values()] : Object.values(advice);
    for (const value of values) if (value && typeof value === "object" && !Array.isArray(value)) direct.push(value);
  }
  return direct;
}

function pickBest(rows) {
  const best = new Map();
  for (const raw of rows) {
    const row = normalizeSnapshot(raw);
    if (!row) continue;
    const current = best.get(row.symbol);
    if (!current) { best.set(row.symbol, row); continue; }
    const rank = VERDICT_RANK[row.verdict] ?? 0;
    const currentRank = VERDICT_RANK[current.verdict] ?? 0;
    if (rank > currentRank || (rank === currentRank && row.side === "sell" && current.side !== "sell")) best.set(row.symbol, row);
  }
  return best;
}

function normalizeChange(change) {
  if (!change || typeof change !== "object") return null;
  const symbol = upper(change.symbol, 15);
  const at = Number(change.at);
  if (!symbol || !SYMBOL.test(symbol) || !isNum(at) || at <= 0) return null;
  const from = normalizeVerdict(change.from) || "ONBEKEND";
  const to = normalizeVerdict(change.to) || "ONBEKEND";
  if (from === to && !change.sideChanged) return null;
  const sideChanged = change.sideChanged === true;
  return {
    at, symbol, from, to,
    label: clean(change.label, 120) || (sideChanged ? `${from} → ${to} (richting)` : `${from} → ${to}`),
    severity: ["info", "warning", "critical"].includes(change.severity) ? change.severity : "info"
  };
}

function normalizeSymbolState(row) {
  if (!row || typeof row !== "object") return null;
  const symbol = upper(row.symbol, 15);
  if (!symbol || !SYMBOL.test(symbol)) return null;
  const verdict = normalizeVerdict(row.verdict);
  if (!verdict) return null;
  const score = Number(row.score);
  const at = Number(row.at);
  return { symbol, side: normalizeSide(row.side), verdict, score: isNum(score) ? Math.round(score) : null, at: isNum(at) && at > 0 ? at : null };
}

export function normalizeAdviceStability(value) {
  const base = { version: ADVICE_STABILITY_VERSION, updatedAt: null, symbols: {}, changes: [], lastChangeAt: null };
  if (!value || typeof value !== "object") return base;
  base.updatedAt = isNum(value.updatedAt) ? value.updatedAt : null;
  base.lastChangeAt = isNum(value.lastChangeAt) ? value.lastChangeAt : null;
  const rows = [];
  if (value.symbols && typeof value.symbols === "object") {
    for (const [symbol, row] of Object.entries(value.symbols)) {
      const normalized = normalizeSymbolState({ ...row, symbol });
      if (normalized) rows.push(normalized);
    }
  } else if (Array.isArray(value.symbols)) {
    for (const row of value.symbols) { const normalized = normalizeSymbolState(row); if (normalized) rows.push(normalized); }
  }
  rows.sort((a, b) => (b.at || 0) - (a.at || 0) || a.symbol.localeCompare(b.symbol));
  for (const row of rows.slice(0, ADVICE_STABILITY_MAX_SYMBOLS)) base.symbols[row.symbol] = row;
  const changes = (Array.isArray(value.changes) ? value.changes : []).map(normalizeChange).filter(Boolean);
  // Bewaar de meest recente wijzigingen, maar geef ze chronologisch terug.
  base.changes = changes.sort((a, b) => a.at - b.at).slice(-ADVICE_STABILITY_MAX_CHANGES);
  return base;
}

export function updateAdviceStability(previous, { advice = null, agents = null, now = Date.now(), limit = 120 } = {}) {
  const base = normalizeAdviceStability(previous);
  const at = isNum(now) ? now : Date.now();
  const rows = rowsFromAdvice(advice);
  const picked = pickBest(rows);
  const maxChanges = Math.max(1, Math.min(ADVICE_STABILITY_MAX_CHANGES, Math.floor(Number(limit) || ADVICE_STABILITY_MAX_CHANGES)));
  const symbols = { ...base.symbols };
  const changes = base.changes.map((change) => ({ ...change }));
  let changed = false;
  let added = 0, updated = 0;

  for (const [symbol, row] of picked) {
    const current = symbols[symbol] || null;
    // De waarnemingstijd is dit poll-moment; een oud "at"-veld uit de adviesrij
    // mag een verse meting niet als verouderd laten lijken.
    const next = { symbol, side: row.side, verdict: row.verdict, score: row.score, at };
    if (!current) {
      // Eerste waarneming is de nulmeting, geen wijziging.
      symbols[symbol] = next;
      changed = true; updated += 1;
      continue;
    }
    const flips = current.verdict !== next.verdict || current.side !== next.side;
    if (!flips) {
      if (current.score !== next.score || current.at !== next.at) {
        symbols[symbol] = next; changed = true; updated += 1;
      }
      continue;
    }
    const sideChanged = current.side !== next.side;
    const severity = next.verdict === "VERKOOP" || current.verdict === "KOOP" ? "warning" : "info";
    changes.push({
      at,
      symbol,
      from: current.verdict,
      to: next.verdict,
      label: sideChanged && current.verdict === next.verdict
        ? `${current.verdict} → ${next.verdict} (richting ${current.side} → ${next.side})`
        : `${current.verdict} → ${next.verdict}`,
      severity
    });
    added += 1;
    symbols[symbol] = next;
    changed = true; updated += 1;
  }

  // Alleen echte wijzigingen tellen; agents is optioneel en secundair. Zonder
  // concrete adviesrijen wijzigen we niets, zodat een poll geen ruis toevoegt.
  void agents;

  if (added > 0) {
    const sorted = changes.sort((a, b) => a.at - b.at).slice(-maxChanges);
    changes.length = 0;
    changes.push(...sorted);
  }

  const entries = Object.values(symbols).sort((a, b) => (b.at || 0) - (a.at || 0) || a.symbol.localeCompare(b.symbol));
  const boundedSymbols = {};
  for (const row of entries.slice(0, ADVICE_STABILITY_MAX_SYMBOLS)) boundedSymbols[row.symbol] = row;

  const next = {
    version: ADVICE_STABILITY_VERSION,
    updatedAt: changed ? at : base.updatedAt,
    symbols: boundedSymbols,
    changes: changes.slice(-ADVICE_STABILITY_MAX_CHANGES),
    lastChangeAt: added > 0 ? at : base.lastChangeAt
  };
  return { stability: next, changed: added > 0 || updated > 0, added, updated, changedSymbols: picked.size };
}

function stabilityLabel(flips, lastAt, now) {
  if (flips >= 3) return { label: "onrustig", tone: "negative" };
  if (flips === 2) return { label: "wisselend", tone: "warning" };
  if (flips === 1) return { label: "één wisseling", tone: "neutral" };
  if (isNum(lastAt) && now - lastAt > DAY_MS * 2) return { label: "verouderd", tone: "warning" };
  return { label: "stabiel", tone: "positive" };
}

export function summarizeAdviceStability(value, { now = Date.now() } = {}) {
  const base = normalizeAdviceStability(value);
  const at = isNum(now) ? now : Date.now();
  const since = at - DAY_MS;
  const recentChanges = base.changes.filter((change) => change.at >= since && change.at <= at);
  const rows = Object.values(base.symbols).map((row) => {
    const own = recentChanges.filter((change) => change.symbol === row.symbol);
    const label = stabilityLabel(own.length, row.at, at);
    return {
      symbol: row.symbol, side: row.side, verdict: row.verdict, score: row.score,
      changes24h: own.length, lastChangeAt: own.length ? own.at(-1).at : null,
      label: label.label, tone: label.tone,
      stabilityPct: Math.max(0, 100 - own.length * 25)
    };
  }).sort((a, b) => b.changes24h - a.changes24h || (b.score ?? -1) - (a.score ?? -1) || a.symbol.localeCompare(b.symbol));

  const unstable = rows.filter((row) => row.changes24h >= 3);
  const changedRows = rows.filter((row) => row.changes24h > 0);
  const latestChanges = recentChanges.slice().reverse().slice(0, 12).map((change) => ({ ...change }));
  const counts = { symbols: rows.length, changed24h: changedRows.length, unstable: unstable.length };
  let verdict = "onbekend";
  if (rows.length) verdict = unstable.length ? "onrustig" : changedRows.length ? "let_op" : "stabiel";
  const summary = !rows.length
    ? "Nog geen adviesstanden vastgelegd."
    : unstable.length
      ? `${unstable.length} munt(en) wisselden de afgelopen 24 uur minstens 3 keer van advies.`
      : changedRows.length
        ? `${changedRows.length} van ${rows.length} munt(en) wisselde in 24 uur; de rest bleef gelijk.`
        : `Alle ${rows.length} gevolgde munt(en) hielden hetzelfde advies in 24 uur.`;
  return {
    updatedAt: base.updatedAt, lastChangeAt: base.lastChangeAt,
    items: rows.slice(0, 12), counts, changes: latestChanges, verdict,
    summary,
    note: "Stabiliteit telt alleen echte wisselingen van het REGIE-advies per munt. Eerste waarneming is de nulmeting; dezelfde stand bij een volgende poll telt niet als wijziging."
  };
}
