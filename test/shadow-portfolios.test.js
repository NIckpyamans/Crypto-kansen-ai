import test from "node:test";
import assert from "node:assert/strict";
import { SHADOW_PORTFOLIOS, normalizeShadowPortfolios, summarizeShadowPortfolios, updateShadowPortfolios } from "../lib/shadow-portfolios.js";
import { advancePaperTrial } from "../lib/engine.js";
import { initialLedger } from "../lib/paper.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const MIN = 60000;
const HOUR = 3600000;
const quote = (bid, ask, at = NOW) => ({ symbol: "SOL", bid, ask, at });
const technical = { fiveMinute: { available: true, bullish: true }, fifteenMinute: { available: true, bullish: true } };
const candidate = (overrides = {}) => ({
  symbol: "SOL", confirmed: false, momentumAligned: true, verticalMove: false,
  plan: { valid: true }, quote: quote(99.9, 100), ...overrides
});
const market = (overrides = {}) => ({
  regime: "neutral", quotes: { SOL: quote(99.9, 100) }, candidates: [candidate()],
  tracked: { SOL: { technical } }, ...overrides
});
const item = (state, id) => state.items[id];

test("three proefportfolios start with €5 and never mutate their input", () => {
  assert.equal(SHADOW_PORTFOLIOS.length, 3);
  const source = { since: null, items: {} };
  const snapshot = structuredClone(source);
  const state = updateShadowPortfolios(source, market({ regime: "risk-off", candidates: [] }), NOW);
  assert.deepEqual(source, snapshot, "the caller's object is not changed");
  assert.equal(state.since, NOW);
  assert.equal(state.updatedAt, NOW);
  for (const def of SHADOW_PORTFOLIOS) {
    assert.deepEqual(item(state, def.id), {
      initialCash: 5, cash: 5, realized: 0, wins: 0, losses: 0, tradesCount: 0,
      position: null, trades: [], day: null, blocked: null
    });
  }
});

test("entry rules differ: early enters momentum, risk-on needs risk-on and confirmed, cautious needs confirmed", () => {
  const watchNeutral = updateShadowPortfolios(null, market({ regime: "neutral", candidates: [candidate({ confirmed: false })] }), NOW);
  assert.equal(item(watchNeutral, "early").position?.symbol, "SOL");
  assert.equal(item(watchNeutral, "risk-on").position, null);
  assert.equal(item(watchNeutral, "cautious").position, null);

  const watchOn = updateShadowPortfolios(null, market({ regime: "risk-on", candidates: [candidate({ confirmed: false })] }), NOW);
  assert.equal(item(watchOn, "early").position?.symbol, "SOL");
  assert.equal(item(watchOn, "risk-on").position, null);

  const confirmedNeutral = updateShadowPortfolios(null, market({ regime: "neutral", candidates: [candidate({ confirmed: true })] }), NOW);
  assert.equal(item(confirmedNeutral, "risk-on").position, null, "neutral is not risk-on");
  assert.ok(item(confirmedNeutral, "cautious").position, "cautious follows the confirmed paperbot entry");

  const confirmedOn = updateShadowPortfolios(null, market({ regime: "risk-on", candidates: [candidate({ confirmed: true })] }), NOW);
  assert.ok(item(confirmedOn, "risk-on").position);
  assert.ok(item(confirmedOn, "early").position);
  assert.ok(item(confirmedOn, "cautious").position);
  assert.ok(item(confirmedOn, "early").position.allocation > item(confirmedOn, "cautious").position.allocation * 1.5,
    "the cautious portfolio risks about half as much");
});

test("exits use the observed bid with 0.5% per side: stop, target, trend break and 72-hour timeout", () => {
  const open = updateShadowPortfolios(null, market({ regime: "risk-on", candidates: [candidate({ confirmed: true })] }), NOW);
  const later = NOW + MIN;
  const stop = updateShadowPortfolios(open, market({
    regime: "risk-on", candidates: [], quotes: { SOL: quote(98, 98.1, later) },
    tracked: { SOL: { technical } }
  }), later);
  for (const def of SHADOW_PORTFOLIOS) {
    const entry = item(stop, def.id);
    assert.equal(entry.position, null);
    assert.equal(entry.tradesCount, 1);
    assert.equal(entry.losses, 1);
    assert.equal(entry.trades[0].reason, "stop");
    assert.ok(entry.trades[0].net < 0);
    assert.ok(item(stop, def.id).cash < 5);
  }

  const target = updateShadowPortfolios(open, market({
    regime: "risk-on", candidates: [], quotes: { SOL: quote(106, 106.1, later) },
    tracked: { SOL: { technical } }
  }), later);
  assert.equal(item(target, "early").trades[0].reason, "target");
  assert.equal(item(target, "early").wins, 1);
  assert.ok(item(target, "early").trades[0].net > 0);

  const broken = updateShadowPortfolios(open, market({
    regime: "risk-on", candidates: [], quotes: { SOL: quote(100.2, 100.3, later) },
    tracked: { SOL: { technical: { fiveMinute: { available: true, bullish: false }, fifteenMinute: { available: true, bullish: true } } } }
  }), later);
  assert.equal(item(broken, "early").trades[0].reason, "trend-break");

  const timedOut = updateShadowPortfolios(open, market({
    regime: "risk-on", candidates: [], quotes: { SOL: quote(100.2, 100.3, NOW + 72 * HOUR + MIN) },
    tracked: { SOL: { technical } }
  }), NOW + 72 * HOUR + MIN);
  assert.equal(item(timedOut, "early").trades[0].reason, "timeout");
});

test("risk limits block new entries without hiding an open position and reset the daily block the next day", () => {
  const dailySource = {
    since: NOW - HOUR,
    items: { cautious: { cash: 5, realized: 0, wins: 1, losses: 1, tradesCount: 2, day: { day: "2026-12-21", net: -0.06 } } }
  };
  const blockedDaily = updateShadowPortfolios(dailySource, market({ regime: "risk-on", candidates: [candidate({ confirmed: true })] }), NOW);
  assert.equal(item(blockedDaily, "cautious").blocked, "daily-loss");
  assert.equal(item(blockedDaily, "cautious").position, null);
  assert.ok(item(blockedDaily, "early").position, "other portfolios are not blocked by cautious's 1% limit");
  assert.ok(item(blockedDaily, "risk-on").position);

  const nextDay = NOW + 24 * HOUR;
  const reset = updateShadowPortfolios(blockedDaily, market({ regime: "risk-on", candidates: [candidate({ confirmed: true, quote: quote(99.9, 100, nextDay) })], quotes: { SOL: quote(99.9, 100, nextDay) } }), nextDay);
  assert.equal(item(reset, "cautious").blocked, null);
  assert.ok(item(reset, "cautious").position, "the daily stop clears on the next UTC day");

  const totalSource = { since: NOW - HOUR, items: { cautious: { cash: 4.8, realized: -0.18, wins: 0, losses: 2, tradesCount: 2 } } };
  const blockedTotal = updateShadowPortfolios(totalSource, market({ regime: "risk-on", candidates: [candidate({ confirmed: true })] }), NOW);
  assert.equal(item(blockedTotal, "cautious").blocked, "total-loss");
  assert.equal(item(blockedTotal, "cautious").position, null);

  const holding = updateShadowPortfolios({
    since: NOW - HOUR,
    items: { cautious: {
      cash: 2.37, realized: 0, wins: 0, losses: 0, tradesCount: 0,
      position: { symbol: "SOL", entry: 100, stop: 99.1, target: 105, allocation: 2.63, units: 2.63 / 100.5, openedAt: NOW - MIN }
    } }
  }, market({ regime: "risk-on", quotes: { SOL: quote(98, 98.1) }, candidates: [] }), NOW);
  assert.equal(item(holding, "cautious").position, null, "an existing position still exits through its stop");
  assert.equal(item(holding, "cautious").trades[0].reason, "stop");
});

test("the summary reports open and realised results without changing the stored state", () => {
  const open = updateShadowPortfolios(null, market({ regime: "risk-on", candidates: [candidate({ confirmed: true })] }), NOW);
  const snapshot = structuredClone(open);
  const summary = summarizeShadowPortfolios(open, new Map([["SOL", quote(103, 103.1, NOW)]]), NOW + MIN);
  assert.deepEqual(open, snapshot);
  assert.equal(summary.items.length, 3);
  const early = summary.items.find((row) => row.id === "early");
  assert.equal(early.tradesCount, 0);
  assert.equal(early.position.symbol, "SOL");
  assert.ok(early.position.openPnlPct > 0);
  assert.ok(early.netPnl > 0);
  const closed = updateShadowPortfolios(open, market({ regime: "risk-on", candidates: [], quotes: { SOL: quote(106, 106.1, NOW + MIN) }, tracked: { SOL: { technical } } }), NOW + MIN);
  const closedSummary = summarizeShadowPortfolios(closed, new Map(), NOW + 2 * MIN);
  const earlyClosed = closedSummary.items.find((row) => row.id === "early");
  assert.equal(earlyClosed.tradesCount, 1);
  assert.equal(earlyClosed.wins, 1);
  assert.equal(earlyClosed.trades[0].reason, "target");
  assert.equal(earlyClosed.position, null);
  assert.ok(earlyClosed.netPnl > 0);
  const raw = normalizeShadowPortfolios({ items: { early: { trades: Array.from({ length: 25 }, (_, index) => ({
    symbol: "SOL", openedAt: NOW + index, closedAt: NOW + index + 1, entry: 100, exit: 101, net: 0.01, reason: "target"
  })) } } });
  assert.equal(raw.items.early.trades.length, 20, "the stored trade list is bounded");
});

test("the paperbot makes the same decision with or without the shadow portfolios field", () => {
  const base = { ...initialLedger(), startedAt: NOW - 1000, endsAt: NOW + 86400000, cash: 5,
    cadence: { ready: true, lastAt: NOW, streak: 12, checks: 12, daily: {} } };
  const marketData = {
    regime: "risk-on", health: { entryReady: true }, entryPolicyVersion: "seed-test",
    candidates: [candidate({ confirmed: true, entryRule: undefined, quote: quote(100, 100.1) })],
    quotes: { SOL: quote(100, 100.1) }, tracked: { SOL: { technical } },
    universe: { decisions: [{ symbol: "SOL", reasons: [] }] }
  };
  const without = advancePaperTrial(base, marketData, NOW);
  const shadow = updateShadowPortfolios(null, marketData, NOW);
  const withShadow = advancePaperTrial({ ...base, shadowPortfolios: shadow }, marketData, NOW);
  assert.deepEqual(withShadow.events, without.events);
  assert.deepEqual(withShadow.pending, without.pending);
  assert.deepEqual(withShadow.position, without.position);
  assert.equal(withShadow.cash, without.cash);
  assert.ok(withShadow.shadowPortfolios);
});
