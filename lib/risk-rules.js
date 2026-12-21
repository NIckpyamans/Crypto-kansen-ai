// Deterministic risk rules from "Build an Algo for a Prop Firm" (Arwaz Az):
// rule checker, position size from stop distance and a governor that stops
// before the external limit would. Pure functions; this module never orders.

export const DEFAULT_GOVERNOR = Object.freeze({ maxDailyLoss: 0.02, maxTotalLoss: 0.07, maxPositions: 1 });

function percent(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}
export function governorFromEnv(env = process.env) {
  const positions = Number(env.RISK_MAX_POSITIONS);
  return {
    maxDailyLoss: percent(env.RISK_DAILY_STOP_PCT, DEFAULT_GOVERNOR.maxDailyLoss),
    maxTotalLoss: percent(env.RISK_TOTAL_STOP_PCT, DEFAULT_GOVERNOR.maxTotalLoss),
    maxPositions: Number.isFinite(positions) && positions >= 1 ? Math.floor(positions) : DEFAULT_GOVERNOR.maxPositions
  };
}

// Checks every bar, as the book requires: a bot that ends up positive can still
// fail because one day dipped below the daily limit first.
// Returns { status: "PASS" | "FAIL" | "TIMEOUT", reason, day }.
export function evaluateRules(equityPerBar, dayPerBar, rules = {}) {
  if (!Array.isArray(equityPerBar) || !Array.isArray(dayPerBar) || equityPerBar.length !== dayPerBar.length)
    throw Error("invalid_rules_input");
  const initial = Number.isFinite(rules.initial) ? rules.initial : equityPerBar[0];
  if (!Number.isFinite(initial) || initial <= 0) throw Error("invalid_rules_input");
  const profitTarget = Number.isFinite(rules.profitTarget) ? rules.profitTarget : 0.10;
  const maxDailyLoss = Number.isFinite(rules.maxDailyLoss) ? rules.maxDailyLoss : 0.05;
  const maxTotalLoss = Number.isFinite(rules.maxTotalLoss) ? rules.maxTotalLoss : 0.10;
  const minTradingDays = Number.isFinite(rules.minTradingDays) ? rules.minTradingDays : 0;
  const maxDays = Number.isFinite(rules.maxDays) ? rules.maxDays : 30;
  const days = new Set();
  let currentDay = null, dayStart = initial;
  for (let i = 0; i < equityPerBar.length; i++) {
    const equity = equityPerBar[i], day = dayPerBar[i];
    if (day !== currentDay) { currentDay = day; dayStart = equity; days.add(day); }
    if (1 - equity / initial > maxTotalLoss) return { status: "FAIL", reason: "total_loss", day };
    if (1 - equity / dayStart > maxDailyLoss) return { status: "FAIL", reason: "daily_loss", day };
    if (equity / initial - 1 >= profitTarget && days.size >= minTradingDays) return { status: "PASS", reason: "profit_target", day };
    if (days.size > maxDays) return { status: "TIMEOUT", reason: "max_days", day };
  }
  return { status: "TIMEOUT", reason: "max_days", day: currentDay };
}

// Position size from the stop distance, never a fixed amount: units =
// (equity x risk%) / stop distance. Rounds down, caps at the available cash and
// returns null when the result is below the minimum (skip instead of over-risk).
export function positionSizeForRisk({ equity, riskPct, entry, stop, minimum = 0 }) {
  if (![equity, riskPct, entry, stop].every(Number.isFinite) || equity <= 0 || riskPct <= 0 || entry <= 0) return null;
  const distance = Math.abs(entry - stop);
  if (!(distance > 0)) return null;
  let units = (equity * riskPct) / distance;
  if (units * entry > equity) units = equity / entry;
  if (minimum > 0) units = Math.floor(units / minimum) * minimum;
  if (!(units > 0) || (minimum > 0 && units < minimum)) return null;
  return { units, amount: units * entry, risk: units * distance };
}

// Governor over the live paper ledger: a stricter internal stop than any
// external limit. Uses closed trades only, so open positions cannot hide a
// realised daily or total loss.
export function ledgerGovernor(ledger, rules = DEFAULT_GOVERNOR, now = Date.now()) {
  const initial = Number.isFinite(ledger?.initialCash) && ledger.initialCash > 0 ? ledger.initialCash : 0;
  const realized = Number.isFinite(ledger?.realized) ? ledger.realized : 0;
  const day = new Date(now).toISOString().slice(0, 10);
  const closedToday = (Array.isArray(ledger?.events) ? ledger.events : [])
    .filter((event) => event?.type === "closed" && Number.isFinite(event.net) && new Date(event.at).toISOString().slice(0, 10) === day);
  const dailyNet = closedToday.reduce((sum, event) => sum + event.net, 0);
  const dailyLoss = initial > 0 ? Math.max(0, -dailyNet) / initial : 0;
  const totalLoss = initial > 0 ? Math.max(0, -realized) / initial : 0;
  const openPositions = ledger?.position ? 1 : 0;
  const checks = {
    dailyLoss: dailyLoss < rules.maxDailyLoss,
    totalLoss: totalLoss < rules.maxTotalLoss,
    maxPositions: openPositions < rules.maxPositions
  };
  const failed = Object.keys(checks).find((key) => !checks[key]) || null;
  const reasonFor = { dailyLoss: "daily_loss_limit", totalLoss: "total_loss_limit", maxPositions: "max_positions" };
  return {
    allowed: !failed, failed, reason: failed ? reasonFor[failed] : null, checks,
    dailyLoss, totalLoss, openPositions, day, rules: { ...rules }
  };
}
