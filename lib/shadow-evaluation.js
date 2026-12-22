// Fixed evaluation rules for the proefportfolio's. No AI, no tuning after the
// facts: a variant gets at most 20 closed trades or 14 days, and the verdict only
// turns "beter" or "slechter" when a 95% band of average net euro per trade lies
// completely above or below zero after at least 10 closed trades.
import { EXECUTION_COST_RATE, MAKER_COST_RATE, PAPER_BUDGET_EUR, STRESS_COST_RATE } from "./config.js";
export const SHADOW_EVAL = Object.freeze({
  minTrades: 10,
  maxTrades: 20,
  maxDays: 14,
  z: 1.96,
  feeBase: EXECUTION_COST_RATE,
  feeLow: MAKER_COST_RATE,
  feeStress: STRESS_COST_RATE,
  rule: "Na minstens 10 afgesloten trades: 'beter' als de onderkant van de 95%-band van het gemiddelde netto resultaat per trade boven €0 ligt, 'slechter' als de bovenkant onder €0 ligt, anders 'onbeslist'. Een variant stopt bij 'slechter', na 20 trades of na 14 dagen."
});
export const REGIMES = Object.freeze(["risk-on", "neutral", "risk-off", "unknown"]);
const DAY = 24 * 3600000;
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => values.length ? sum(values) / values.length : null;

export function evaluateTrades(trades = []) {
  const nets = (Array.isArray(trades) ? trades : []).map((trade) => Number(trade?.net)).filter(Number.isFinite);
  const n = nets.length;
  if (!n) {
    return { n: 0, mean: null, lower: null, upper: null, status: "te weinig trades", verdict: "onbeslist", minTrades: SHADOW_EVAL.minTrades, rule: SHADOW_EVAL.rule };
  }
  const avg = mean(nets);
  const variance = n > 1 ? sum(nets.map((value) => (value - avg) ** 2)) / (n - 1) : 0;
  const margin = n > 1 ? SHADOW_EVAL.z * Math.sqrt(variance / n) : null;
  const lower = margin === null ? null : avg - margin;
  const upper = margin === null ? null : avg + margin;
  const enough = n >= SHADOW_EVAL.minTrades && margin !== null;
  const status = !enough ? "te weinig trades" : lower > 0 ? "beter" : upper < 0 ? "slechter" : "onbeslist";
  return {
    n, mean: round(avg, 4), lower: round(lower, 4), upper: round(upper, 4),
    status, verdict: status === "beter" || status === "slechter" ? status : "onbeslist",
    minTrades: SHADOW_EVAL.minTrades, rule: SHADOW_EVAL.rule
  };
}

export function maxDaysMs() { return SHADOW_EVAL.maxDays * DAY; }

export function buildEquityCurve({ initialCash = PAPER_BUDGET_EUR, trades = [], openValue = null, since = null, now = Date.now() } = {}) {
  const closed = (Array.isArray(trades) ? trades : []).filter((trade) => Number.isFinite(trade?.net) && Number.isFinite(trade?.closedAt))
    .sort((a, b) => a.closedAt - b.closedAt);
  const start = Number.isFinite(since) ? since : (closed[0]?.openedAt ?? now);
  let value = initialCash;
  const curve = [{ at: start, value: round(value, 4) }];
  for (const trade of closed) {
    value += trade.net;
    curve.push({ at: trade.closedAt, value: round(value, 4) });
  }
  if (Number.isFinite(openValue)) curve.push({ at: now, value: round(openValue, 4) });
  if (curve.length === 1) curve.push({ at: now, value: round(value, 4) });
  return curve;
}

export function maxDrawdownPct(curve = []) {
  let peak = -Infinity, worst = 0;
  for (const point of Array.isArray(curve) ? curve : []) {
    const value = Number(point?.value);
    if (!Number.isFinite(value)) continue;
    if (value > peak) peak = value;
    if (peak > 0) worst = Math.max(worst, ((peak - value) / peak) * 100);
  }
  return round(worst, 2);
}

export function summarizeRegimes(trades = []) {
  const base = Object.fromEntries(REGIMES.map((regime) => [regime, { n: 0, wins: 0, net: 0 }]));
  for (const trade of Array.isArray(trades) ? trades : []) {
    if (!Number.isFinite(trade?.net)) continue;
    const key = REGIMES.includes(trade.regime) ? trade.regime : "unknown";
    base[key].n += 1;
    if (trade.net > 0) base[key].wins += 1;
    base[key].net += trade.net;
  }
  return Object.fromEntries(Object.entries(base).map(([key, row]) => [key, { n: row.n, wins: row.wins, net: round(row.net, 2) }]));
}

export function aggregateExecution(trades = []) {
  const list = (Array.isArray(trades) ? trades : []).filter((trade) => Number.isFinite(trade?.net));
  const withMetrics = list.filter((trade) => trade.metrics && typeof trade.metrics === "object");
  const latencies = withMetrics.map((trade) => trade.metrics.latencyMs).filter(Number.isFinite);
  const drifts = withMetrics.map((trade) => trade.metrics.decisionToFillPct).filter(Number.isFinite);
  const spreads = withMetrics.map((trade) => trade.metrics.spreadAtDecisionPct).filter(Number.isFinite);
  const lowFeeNets = list.map((trade) => Number.isFinite(trade.netLowFee) ? trade.netLowFee : trade.net);
  const stressFeeNets = list.map((trade) => Number.isFinite(trade.netStressFee) ? trade.netStressFee : trade.net);
  const baseFeeNets = list.map((trade) => trade.net);
  const fees = list.map((trade) => trade.fees).filter(Number.isFinite);
  const avgLatencyMs = mean(latencies), avgDriftPct = mean(drifts), avgSpreadPct = mean(spreads);
  const netBaseFee = sum(baseFeeNets), netLowFee = sum(lowFeeNets), netStressFee = sum(stressFeeNets);
  return {
    trades: withMetrics.length,
    avgLatencyMs: avgLatencyMs === null ? null : Math.round(avgLatencyMs),
    avgDriftPct: round(avgDriftPct, 3),
    avgSpreadPct: round(avgSpreadPct, 3),
    fees: round(sum(fees), 4),
    netBaseFee: round(netBaseFee, 4),
    netLowFee: round(netLowFee, 4),
    lowFeeDelta: round(netLowFee - netBaseFee, 4),
    netStressFee: round(netStressFee, 4),
    stressFeeDelta: round(netStressFee - netBaseFee, 4)
  };
}
