// Advice ageing and residual value. Each REGIE advice gets a confidence score
// (0-100) that decays with time since it was issued. Levels expire when the
// paperbot's own entry window has passed. This module only labels; it never
// changes an order or the paper register.
export const ADVICE_HALF_LIFE_MS = 90 * 60000;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

export function freshnessFor(at, now, { halfLifeMs = ADVICE_HALF_LIFE_MS, expiresAt = null } = {}) {
  const issued = typeof at === "string" ? Date.parse(at) : at;
  if (!isNum(issued)) return { ageMinutes: null, factor: 1, residualPct: null, expired: false, state: "onbekend" };
  const age = Math.max(0, now - issued);
  const factor = Math.pow(0.5, age / halfLifeMs);
  const expired = isNum(expiresAt) && expiresAt > 0 && now >= expiresAt;
  const state = expired ? "verlopen" : factor >= 0.6 ? "vers" : factor >= 0.3 ? "verouderd" : "zwak";
  return { ageMinutes: Math.round(age / 60000), factor: round(factor, 3), residualPct: round(factor * 100, 0),
    expired, state, expiresAt: isNum(expiresAt) ? expiresAt : null };
}

function levelsState(levels, now, quote) {
  if (!levels || typeof levels !== "object") return { state: "geen niveaus", residualPct: null };
  const bid = Number(quote?.bid) || null;
  const expiresAt = Number(levels.expiresAt) || null;
  if (expiresAt && now >= expiresAt) return { state: "verlopen", residualPct: 0, expiresAt };
  if (bid !== null && isNum(levels.stop) && bid <= levels.stop) return { state: "ongeldig", residualPct: 0, expiresAt };
  if (bid !== null && isNum(levels.target) && bid >= levels.target) return { state: "doel geraakt", residualPct: 100, expiresAt };
  if (bid !== null && isNum(levels.entry) && isNum(levels.stop) && levels.entry > levels.stop) {
    const progress = Math.max(0, Math.min(1, (bid - levels.stop) / (levels.entry - levels.stop)));
    return { state: "open", residualPct: round(progress * 100, 0), expiresAt };
  }
  return { state: "open", residualPct: null, expiresAt };
}

export function assessAdviceFreshness(advice, { quotes = new Map(), now = Date.now() } = {}) {
  const list = [];
  const consider = (row, scope) => {
    if (!row || typeof row !== "object") return;
    const at = row.at ? Date.parse(row.at) : null;
    const fresh = freshnessFor(at, now, { expiresAt: Number(row.levels?.expiresAt) || null });
    const quote = row.symbol ? quotes?.get?.(row.symbol) : null;
    const levels = levelsState(row.levels, now, quote);
    const residual = fresh.expired || levels.residualPct === 0 ? 0
      : levels.residualPct !== null && fresh.residualPct !== null ? Math.round((levels.residualPct + fresh.residualPct) / 2)
        : levels.residualPct ?? fresh.residualPct;
    list.push({
      scope, side: row.side || null, symbol: row.symbol || null, verdict: row.advice || row.verdict || null,
      score: isNum(row.score) ? row.score : null, ageMinutes: fresh.ageMinutes, decayFactor: fresh.factor,
      state: fresh.expired || levels.state === "verlopen" ? "verlopen" : levels.state === "ongeldig" ? "ongeldig"
        : levels.state !== "geen niveaus" ? (levels.state === "open" && fresh.state === "zwak" ? "zwak" : levels.state) : fresh.state,
      levelsState: levels.state, residualPct: residual, expiresAt: fresh.expiresAt ?? levels.expiresAt ?? null, headline: row.headline || null
    });
  };
  if (advice?.advisor) {
    consider({ ...advice.advisor, at: advice.advisor.at || advice.at, levels: advice.advisor.levels || advice.levels }, "samenvattend");
  }
  for (const row of Array.isArray(advice?.buy) ? advice.buy : []) consider(row, "koop");
  for (const row of Array.isArray(advice?.sell) ? advice.sell : []) consider(row, "verkoop");
  // Het best bruikbare niveau telt; een samenvattend advies zonder niveaus
  // overschaduwt de koop- en verkoopregels met echte stop en doel niet.
  const withLevels = list.filter((row) => row.scope !== "samenvattend");
  const pool = withLevels.length ? withLevels : list;
  const bestResidual = pool.reduce((top, row) => row.residualPct !== null && (top === null || row.residualPct > top) ? row.residualPct : top, null);
  return { now, halfLifeMs: ADVICE_HALF_LIFE_MS, items: list, bestResidualPct: bestResidual,
    note: "Halfwaardetijd 90 minuten. Restwaarde daalt met de tijd en met de afstand tot stop of doel; verlopen koopzones tellen als 0." };
}
