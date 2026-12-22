import test from "node:test";
import assert from "node:assert/strict";
import {
  REGIE_MAX_TRADES, REGIE_PORTFOLIO_VERSION, normalizeRegiePortfolio, summarizeRegiePortfolio, updateRegiePortfolio
} from "../lib/regie-portfolio.js";

const T0 = Date.parse("2026-12-22T10:00:00Z");
const HOUR = 3600000;
const quote = (bid, ask, extra = {}) => new Map([["SOL", { symbol: "SOL", bid, ask, mid: (bid + ask) / 2, stale: false, ...extra }]]);
const buyAdvice = (overrides = {}) => ({
  verdict: "KOOP", symbol: "SOL",
  buyAdvices: [{ side: "buy", advice: "KOOP", symbol: "SOL", levels: { entry: 100, stop: 99.1, target: 105, source: "paperbot-koopzone" } }],
  sellAdvices: [], ...overrides
});
const koopAdvice = { buyAdvices: [{ side: "buy", advice: "KOOP", symbol: "SOL", levels: { stop: 99.1, target: 105 } }] };

test("the REGIE portfolio opens once on a KOOP advice at the ask price with 0.25% costs and a 2% risk cap", () => {
  const result = updateRegiePortfolio(null, { advice: buyAdvice(), quotes: quote(99.9, 100), now: T0 });
  assert.equal(result.changed, true);
  assert.equal(result.opened, true);
  assert.equal(result.closed, false);
  const p = result.portfolio;
  assert.equal(p.version, REGIE_PORTFOLIO_VERSION);
  assert.equal(p.initialCash, 50);
  assert.equal(p.cash, 0);
  assert.equal(p.position.symbol, "SOL");
  assert.equal(p.position.entry, 100);
  assert.equal(p.position.stop, 99.1);
  assert.equal(p.position.target, 105);
  assert.equal(p.position.allocation, 50);
  assert.ok(Math.abs(p.position.units - 50 / (100 * 1.0025)) < 1e-12);
  const loss = p.position.allocation - p.position.units * p.position.stop * (1 - 0.0025);
  assert.ok(loss <= 1 + 1e-9, `stop loss ${loss} stays within 2% of €50`);
  assert.equal(p.position.entryFee > 0, true);
  const repeat = updateRegiePortfolio(p, { advice: buyAdvice(), quotes: quote(99.9, 100), now: T0 + 60000 });
  assert.equal(repeat.opened, false);
  assert.equal(repeat.changed, false);
  assert.equal(repeat.portfolio.position.openedAt, T0);
});

test("WACHT, GEBLOKKEERD, KOOPKANDIDAAT and other symbols do not open a position", () => {
  for (const advice of [
    { verdict: "WACHT", symbol: "SOL", buyAdvices: [{ advice: "WACHT", symbol: "SOL", levels: {} }] },
    { verdict: "GEBLOKKEERD", symbol: "SOL", buyAdvices: [{ advice: "GEBLOKKEERD", symbol: "SOL", levels: {} }] },
    { verdict: "KOOPKANDIDAAT", symbol: "SOL", buyAdvices: [{ advice: "KOOPKANDIDAAT", symbol: "SOL", levels: {} }] }
  ]) {
    const result = updateRegiePortfolio(null, { advice, quotes: quote(99.9, 100), now: T0 });
    assert.equal(result.opened, false);
    assert.equal(result.portfolio.position, null);
    assert.equal(result.portfolio.cash, 50);
  }
  const other = updateRegiePortfolio(null, { advice: { buyAdvices: [{ advice: "KOOP", symbol: "ETH", levels: {} }] }, quotes: quote(99.9, 100), now: T0 });
  assert.equal(other.opened, false);
  assert.equal(other.portfolio.lastSkip.reason, "geen_verse_koers");
  assert.equal(other.portfolio.lastSkip.symbol, "ETH");
});

test("an exit follows stop, target, 72 hours and a VERKOOP advice, against the bid with costs", () => {
  for (const [label, bid, now, sellAdvices, reason] of [
    ["stop", 99, T0 + HOUR, [], "stop"],
    ["target", 105.5, T0 + HOUR, [], "doel"],
    ["timeout", 101, T0 + 72 * HOUR, [], "72u"],
    ["advice", 101, T0 + HOUR, [{ side: "sell", advice: "VERKOOP", symbol: "SOL" }], "advies"]
  ]) {
    const opened = updateRegiePortfolio(null, { advice: buyAdvice(), quotes: quote(99.9, 100), now: T0 }).portfolio;
    const result = updateRegiePortfolio(opened, { advice: { buyAdvices: [], sellAdvices }, quotes: quote(bid - 0.1, bid), now });
    assert.equal(result.closed, true, label);
    assert.equal(result.portfolio.position, null, label);
    assert.equal(result.portfolio.trades.length, 1, label);
    const trade = result.portfolio.trades[0];
    assert.equal(trade.reason, reason);
    assert.equal(trade.exit, bid - 0.1);
    const expectedProceeds = trade.units * trade.exit * (1 - 0.0025);
    assert.ok(Math.abs(result.portfolio.cash - expectedProceeds) < 1e-6);
    assert.ok(Math.abs(trade.net - (expectedProceeds - 50)) < 1e-5);
    if (reason === "target") assert.equal(result.portfolio.wins, 1);
    if (reason === "stop") assert.equal(result.portfolio.losses, 1);
  }
});

test("a missing or stale quote never opens or closes a position", () => {
  const opened = updateRegiePortfolio(null, { advice: buyAdvice(), quotes: quote(99.9, 100), now: T0 }).portfolio;
  const stale = updateRegiePortfolio(opened, { quotes: quote(80, 80, { stale: true }), now: T0 + 2 * HOUR });
  assert.equal(stale.closed, false);
  assert.equal(stale.changed, false);
  assert.equal(stale.portfolio.position.symbol, "SOL");
  const missing = updateRegiePortfolio(opened, { quotes: new Map(), now: T0 + 2 * HOUR });
  assert.equal(missing.closed, false);
  const noOpen = updateRegiePortfolio(null, { advice: buyAdvice(), quotes: new Map(), now: T0 });
  assert.equal(noOpen.opened, false);
  assert.equal(noOpen.changed, true);
  assert.deepEqual(noOpen.portfolio.lastSkip, { at: T0, reason: "geen_verse_koers", symbol: "SOL" });
});

test("a wide stop shrinks the position so the estimated stop loss never exceeds 2% of cash", () => {
  const advice = { verdict: "KOOP", symbol: "SOL", buyAdvices: [{ advice: "KOOP", symbol: "SOL", levels: { stop: 94, target: 106 } }], sellAdvices: [] };
  const { portfolio } = updateRegiePortfolio(null, { advice, quotes: quote(99.9, 100), now: T0 });
  assert.ok(portfolio.position.allocation < 50);
  const loss = portfolio.position.allocation - portfolio.position.units * 94 * (1 - 0.0025);
  assert.ok(loss <= 1 + 1e-9);
  assert.ok(portfolio.cash > 0);
  assert.equal(portfolio.position.stop, 94);
});

test("missing levels fall back to the paperbot default stop of 0.9% and target of 5%", () => {
  const advice = { verdict: "KOOP", symbol: "SOL", buyAdvices: [{ advice: "KOOP", symbol: "SOL", levels: {} }], sellAdvices: [] };
  const { portfolio } = updateRegiePortfolio(null, { advice, quotes: quote(99.9, 100), now: T0 });
  assert.ok(Math.abs(portfolio.position.stop - 100 * 0.991) < 1e-9);
  assert.ok(Math.abs(portfolio.position.target - 105) < 1e-9);
});

test("successive trades update cash, realized result and win/loss counts", () => {
  let state = updateRegiePortfolio(null, { advice: buyAdvice(), quotes: quote(99.9, 100), now: T0 }).portfolio;
  state = updateRegiePortfolio(state, { advice: { buyAdvices: [], sellAdvices: [] }, quotes: quote(105.4, 105.5), now: T0 + HOUR }).portfolio;
  const firstCash = state.cash;
  assert.ok(firstCash > 50);
  const next = updateRegiePortfolio(state, { advice: buyAdvice(), quotes: quote(99.9, 100), now: T0 + 2 * HOUR });
  assert.equal(next.opened, true);
  assert.ok(next.portfolio.cash < 0.01, "the allocation is floored to whole cents");
  const closed = updateRegiePortfolio(next.portfolio, { advice: { buyAdvices: [], sellAdvices: [] }, quotes: quote(98.9, 99), now: T0 + 3 * HOUR }).portfolio;
  assert.equal(closed.trades.length, 2);
  assert.equal(closed.wins, 1);
  assert.equal(closed.losses, 1);
  assert.ok(closed.realized < 2);
});

test("normalisation drops malformed positions and trades and bounds the archive", () => {
  const trades = Array.from({ length: REGIE_MAX_TRADES + 5 }, (_, index) => ({
    symbol: "SOL", openedAt: T0 + index, closedAt: T0 + index + 1000, entry: 100, exit: 101, units: 0.4, allocation: 40, net: 0.3, reason: "doel"
  }));
  const clean = normalizeRegiePortfolio({ initialCash: "x", cash: -5, wins: -1, position: { symbol: "SOL", entry: 0 }, trades: [...trades, { symbol: "bad symbol" }], lastSkip: { at: T0, reason: "onbekend" } });
  assert.equal(clean.initialCash, 50);
  assert.equal(clean.cash, 50);
  assert.equal(clean.wins, 0);
  assert.equal(clean.position, null);
  assert.equal(clean.trades.length, REGIE_MAX_TRADES);
  assert.equal(clean.lastSkip, null);
  assert.equal(normalizeRegiePortfolio("kapot").cash, 50);
  assert.equal(normalizeRegiePortfolio(null, { initialCash: 100 }).initialCash, 100);
});

test("the summary compares the REGIE portfolio with the paperbot and cash", () => {
  const opened = updateRegiePortfolio(null, { advice: buyAdvice(koopAdvice), quotes: quote(99.9, 100), now: T0 }).portfolio;
  const summary = summarizeRegiePortfolio(opened, {
    quotes: quote(101.9, 102), now: T0 + HOUR,
    paperPortfolio: { equity: 51.25, netPnl: 1.25, roiPct: 2.5, closedTrades: 4, wins: 3, losses: 1 }
  });
  assert.equal(summary.readOnly, true);
  assert.equal(summary.orderPlaced, false);
  assert.equal(summary.closedTrades, 0);
  assert.equal(summary.position.symbol, "SOL");
  assert.equal(summary.position.mark, 101.9);
  assert.ok(summary.position.openPnl > 0);
  assert.ok(Math.abs(summary.equity - (summary.cash + summary.position.valueEur)) < 0.02);
  assert.deepEqual(summary.benchmark.cash, { equity: 50, netPnl: 0, roiPct: 0 });
  assert.deepEqual(summary.benchmark.paperbot, { equity: 51.25, netPnl: 1.25, roiPct: 2.5, closedTrades: 4 });
  assert.match(summary.rule, /REGIE-proef/);
  const empty = summarizeRegiePortfolio(null, { paperPortfolio: null });
  assert.equal(empty.equity, 50);
  assert.equal(empty.benchmark.paperbot, null);
  assert.equal(empty.position, null);
});
