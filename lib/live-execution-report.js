// Live-versus-paper execution report with an automatic brake. Compares every
// closed live trade with its mirrored paper trade, tracks slippage, fees and
// the average difference, and stops live trading when execution structurally
// underperforms paper. Read-only until the brake fires; never places an order.
import { summarizeLiveLog } from "./live-log.js";
import { stopLive, tradingMode } from "./live.js";

export const EXECUTION_MIN_SAMPLE = 5;
export const EXECUTION_AVG_DIFF_LIMIT_EUR = -0.25;
export const EXECUTION_MAX_SPREAD_PCT = 0.8;

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 4) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

export function buildExecutionReport(state, now = Date.now()) {
  const log = summarizeLiveLog(state);
  const items = log.items;
  const matched = items.filter((item) => isNum(item.differencePnlEur));
  const spreads = items.map((item) => item.spreadAtDecisionPct).filter(isNum);
  const entrySpreads = spreads.length ? mean(spreads) : null;
  const avgDiff = mean(matched.map((item) => item.differencePnlEur));
  const wins = matched.filter((item) => item.differencePnlEur > 0).length;
  const partials = items.filter((item) => item.partial).length;
  const reasons = [];
  if (matched.length >= EXECUTION_MIN_SAMPLE && avgDiff !== null && avgDiff < EXECUTION_AVG_DIFF_LIMIT_EUR) {
    reasons.push({ code: "live_underperforms_paper", detail: `Gemiddeld ${avgDiff.toFixed(2)} EUR verschil per afgesloten trade (${matched.length} paren).` });
  }
  const wide = spreads.filter((value) => value > EXECUTION_MAX_SPREAD_PCT);
  if (items.length >= 3 && wide.length >= 3 && wide.length / Math.max(1, spreads.length) >= 0.6) {
    reasons.push({ code: "spread_often_wide", detail: `Bij ${wide.length} van ${spreads.length} live trades was de spread bij besluit boven ${EXECUTION_MAX_SPREAD_PCT}%.` });
  }
  const brake = { active: reasons.length > 0, reasons, checkedAt: now,
    message: reasons.length ? `Automatische rem: ${reasons.map((reason) => reason.detail).join(" ")} Nieuwe echte instappen staan uit.` : "Geen rem nodig." };
  return {
    now, source: "live-execution-report", liveMode: tradingMode(state) === "live",
    count: items.length, matched: matched.length, partials, wins,
    totals: { ...log.totals, paperMatchedNet: round(matched.reduce((sum, item) => sum + (item.paperNet || 0), 0), 4),
      avgDifferenceEur: round(avgDiff, 4), avgEntrySpreadPct: round(entrySpreads, 3) },
    items: items.slice(0, 20).map((item) => ({
      symbol: item.symbol, at: item.at, pnlEur: item.pnlEur, paperNet: item.paperNet,
      differencePnlEur: item.differencePnlEur, buyAveragePrice: item.buyAveragePrice, sellAveragePrice: item.sellAveragePrice,
      spreadAtDecisionPct: item.spreadAtDecisionPct, partial: item.partial
    })),
    brake,
    rules: { minSample: EXECUTION_MIN_SAMPLE, avgDiffLimitEur: EXECUTION_AVG_DIFF_LIMIT_EUR, maxSpreadPct: EXECUTION_MAX_SPREAD_PCT },
    note: "Vergelijkt echte vullingen met de gespiegelde papertrade. De rem stopt de livehandel automatisch bij structureel slechtere uitvoering."
  };
}

// Apply the automatic brake to a live ledger. Returns the report with
// `brake.applied` set when live trading was stopped in this call.
export function applyExecutionBrake(state, now = Date.now()) {
  const report = buildExecutionReport(state, now);
  if (report.brake.active && tradingMode(state) === "live") {
    stopLive(state, report.brake.reasons[0].code, now);
    report.brake.applied = true;
  }
  return report;
}
