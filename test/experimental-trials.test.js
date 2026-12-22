import test from "node:test";
import assert from "node:assert/strict";
import { limitTrialNeedsMarket, summarizeLimitOrderTrial, updateLimitOrderTrial } from "../lib/limit-order-trial.js";
import { summarizeMultiPositionTrial, updateMultiPositionTrial } from "../lib/multi-position-trial.js";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const MIN = 60000;
const frame = { available: true, close: 101, ema20: 100, ema50: 99, bullish: true, rsi: 58, volumeRatio: 2 };
const technical = { available: true, aligned: true, structure: true, volumeConfirmed: true, fiveMinute: frame, fifteenMinute: frame, oneHour: frame, fourHour: frame, oneDay: frame };
const quote = (symbol, bid, ask, at = NOW) => ({ symbol, bid, ask, at, mid: (bid + ask) / 2 });
const candidate = (symbol, q) => ({ symbol, confirmed: true, technical, eligible: true, externalCheck: { status: "ok" }, quote: q });
function market(quotes, symbols = ["SOL"], overrides = {}) {
  const candidates = symbols.map((symbol) => candidate(symbol, quotes[symbol]));
  return { regime: "risk-on", health: { entryReady: true }, entryPolicyVersion: "test-policy-without-entry-rule",
    candidates, quotes, tracked: Object.fromEntries(symbols.map((symbol) => [symbol, { symbol, technical, eligible: true, externalCheck: { status: "ok" } }])),
    universe: { decisions: symbols.map((symbol) => ({ symbol, reasons: [] })) }, ...overrides };
}

test("limit-order trial places a resting limit in the zone, fills lower and uses maker costs", () => {
  assert.equal(limitTrialNeedsMarket(null), true);
  const firstQuote = quote("SOL", 99.9, 100);
  const first = updateLimitOrderTrial(null, { market: market({ SOL: firstQuote }), now: NOW, entryAllowed: true });
  assert.equal(first.pending.symbol, "SOL");
  assert.ok(first.pending.limitPrice < 100, "limit rests below the current ask");
  assert.equal(first.position, null);

  const fillQuote = quote("SOL", 99.55, 99.6, NOW + MIN);
  const filled = updateLimitOrderTrial(first, { market: market({ SOL: fillQuote }), now: NOW + MIN, entryAllowed: true });
  assert.equal(filled.pending, null);
  assert.equal(filled.position.symbol, "SOL");
  assert.ok(Math.abs(filled.position.entry - 99.6) < 1e-9, "the fill is at the lower ask, not above the limit");
  assert.ok(filled.position.savedVsAskPct > 0);
  assert.equal(limitTrialNeedsMarket(filled), false);

  const exitQuote = quote("SOL", 106, 106.1, NOW + 2 * MIN);
  const closed = updateLimitOrderTrial(filled, { market: market({ SOL: exitQuote }), now: NOW + 2 * MIN, entryAllowed: true });
  assert.equal(closed.position, null);
  assert.equal(closed.trades.length, 1);
  assert.equal(closed.trades[0].reason, "target");
  assert.ok(closed.trades[0].net > 0);
  const summary = summarizeLimitOrderTrial(closed, { quotes: { SOL: exitQuote }, now: NOW + 2 * MIN });
  assert.equal(summary.tradesCount, 1);
  assert.equal(summary.wins, 1);
  assert.equal(summary.feeRatePct, 0.15);
  assert.ok(summary.netPnl > 0);
  assert.match(summary.rule, /limietorder/i);
});

test("multi-position trial holds at most three positions within 1% each and 2% total risk", () => {
  const symbols = ["SOL", "ETH", "ADA", "DOT"];
  const quotes = Object.fromEntries(symbols.map((symbol) => [symbol, quote(symbol, 99.9, 100)]));
  const first = updateMultiPositionTrial(null, { market: market(quotes, symbols), now: NOW, entryAllowed: true });
  assert.equal(first.positions.length, 3, "never more than three positions");
  assert.equal(first.positions.some((position) => position.symbol === "DOT"), false);
  assert.ok(first.positions.every((position) => position.allocation <= 50 / 3 + 0.02), "each position uses at most one slot of the equity");
  const riskUsed = first.positions.reduce((sum, position) => sum + position.riskEur, 0);
  assert.ok(riskUsed <= 50 * 0.02 + 1e-6, "total stop risk stays within 2%");
  assert.ok(first.positions.every((position) => position.riskEur <= 50 * 0.01 + 1e-6), "each stop risk stays within 1%");

  const summary = summarizeMultiPositionTrial(first, { quotes, now: NOW });
  assert.equal(summary.positions.length, 3);
  assert.equal(summary.tradesCount, 0);
  assert.equal(summary.totalRiskPct, 2);
  assert.equal(summary.perPositionRiskPct, 1);
  assert.ok(summary.riskUsedEur <= summary.riskLimitEur + 1e-6);
  assert.match(summary.decisionRule, /30 afgesloten trades/);

  const nextQuotes = { ...quotes, SOL: quote("SOL", 106, 106.1, NOW + MIN), ETH: quote("ETH", 99.9, 100, NOW + MIN),
    ADA: quote("ADA", 99.9, 100, NOW + MIN), DOT: quote("DOT", 99.9, 100, NOW + MIN) };
  const second = updateMultiPositionTrial(first, { market: market(nextQuotes, symbols), now: NOW + MIN, entryAllowed: true });
  assert.equal(second.trades.length, 1);
  assert.equal(second.trades[0].symbol, "SOL");
  assert.equal(second.positions.length, 3, "a closed slot can be filled by the next candidate");
  assert.equal(second.positions.some((position) => position.symbol === "SOL"), false, "the closed symbol is not re-bought in the same scan");
  assert.equal(second.positions.some((position) => position.symbol === "DOT"), true);
});
