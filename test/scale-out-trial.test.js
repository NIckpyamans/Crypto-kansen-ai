import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeScaleOutTrial, summarizeScaleOutTrial, updateScaleOutTrial,
  SCALE_OUT_FIRST_TARGET_PCT, SCALE_OUT_SECOND_TARGET_PCT
} from "../lib/scale-out-trial.js";
import { ENTRY_RULE_VERSION } from "../lib/paper-entry-rules.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const quote = (bid, at) => ({ symbol: "SOL", bid, ask: bid + 0.1, at });
const openState = (overrides = {}) => ({
  version: 1, initialCash: 50, cash: 0, realized: 0, wins: 0, losses: 0, since: NOW - 1000, updatedAt: NOW - 1000,
  trades: [], tradesCount: 0, firstTargetsHit: 0,
  position: { symbol: "SOL", entry: 100, stop: 99.1, target1: 102.5, target2: 105, allocation: 50,
    units: 50 / (100 * 1.0025), remainingUnits: 50 / (100 * 1.0025), openedAt: NOW - 1000, regime: "risk-on" },
  ...overrides
});
const market = (bid, at) => ({ regime: "risk-on", health: { entryReady: true }, quotes: { SOL: quote(bid, at) }, tracked: {}, candidates: [] });

test("the scale-out trial sells half at +2.5%, moves the stop to entry and lets the rest run to +5%", () => {
  const opened = updateScaleOutTrial(openState(), { market: market(101, NOW), now: NOW });
  assert.equal(opened.firstTargetsHit, 0);
  assert.equal(opened.position.firstTakenAt, null);

  const first = updateScaleOutTrial(opened, { market: market(102.6, NOW + 1000), now: NOW + 1000 });
  assert.equal(first.firstTargetsHit, 1);
  assert.ok(first.position, "half the position stays open");
  assert.equal(first.position.firstTakenAt, NOW + 1000);
  assert.equal(first.position.firstExit, 102.6);
  assert.equal(first.position.stop, 100, "the stop moves to the entry price");
  assert.ok(Math.abs(first.position.remainingUnits - first.position.units / 2) < 1e-12);
  assert.ok(first.cash > 25 && first.cash < 26, "the first half is paid out net of costs");

  const closed = updateScaleOutTrial(first, { market: market(105.1, NOW + 2000), now: NOW + 2000 });
  assert.equal(closed.position, null);
  assert.equal(closed.wins, 1);
  assert.equal(closed.losses, 0);
  assert.equal(closed.trades.length, 1);
  assert.equal(closed.trades[0].reason, "target");
  assert.equal(closed.trades[0].firstExit, 102.6);
  assert.equal(closed.trades[0].secondExit, 105.1);
  assert.ok(closed.trades[0].net > 0);
  const summary = summarizeScaleOutTrial(closed, { quotes: new Map([["SOL", quote(105.1, NOW + 2000)]]), now: NOW + 2000 });
  assert.equal(summary.firstTargetsHit, 1);
  assert.equal(summary.firstTargetPct, SCALE_OUT_FIRST_TARGET_PCT * 100);
  assert.equal(summary.secondTargetPct, SCALE_OUT_SECOND_TARGET_PCT * 100);
  assert.equal(summary.readOnly, true);
  assert.equal(summary.orderPlaced, false);
  assert.equal(summary.tradesCount, 1);
  assert.equal(summary.trades.length, 1);
  assert.equal(summary.evaluation.minTrades, 30);
});

test("after the first sale the rest closes at the breakeven stop while an untouched position uses its original stop", () => {
  const afterFirst = openState({
    firstTargetsHit: 1, cash: 25.5, realized: 0.5,
    position: { ...openState().position, firstTakenAt: NOW - 500, firstExit: 102.6, firstProceeds: 25.5,
      firstCost: 25, firstNet: 0.5, firstFee: 0.06, stop: 100, remainingUnits: 25 / (100 * 1.0025) }
  });
  const breakeven = updateScaleOutTrial(afterFirst, { market: market(99.9, NOW), now: NOW });
  assert.equal(breakeven.position, null);
  assert.equal(breakeven.trades[0].reason, "breakeven-stop");

  const untouched = updateScaleOutTrial(openState(), { market: market(99.05, NOW), now: NOW });
  assert.equal(untouched.position, null);
  assert.equal(untouched.losses, 1);
  assert.equal(untouched.trades[0].reason, "stop");
  assert.ok(untouched.trades[0].net < 0);
});

test("the trial opens at most one fictional position with the same entry rules and respects the risk limit", () => {
  const candidate = { symbol: "SOL", confirmed: true, entryRule: { action: "allow", reason: "volume-breakout" },
    quote: { symbol: "SOL", bid: 99.9, ask: 100, at: NOW } };
  const entryMarket = { regime: "risk-on", health: { entryReady: true }, entryPolicyVersion: ENTRY_RULE_VERSION,
    candidates: [candidate], quotes: { SOL: quote(99.9, NOW) }, tracked: {} };
  const entered = updateScaleOutTrial(null, { market: entryMarket, now: NOW });
  assert.ok(entered.position, "the candidate is entered with the trial cash");
  assert.equal(entered.position.symbol, "SOL");
  assert.equal(entered.position.entry, 100);
  assert.ok(Math.abs(entered.position.target1 - 102.5) < 1e-9);
  assert.ok(Math.abs(entered.position.target2 - 105) < 1e-9);
  assert.equal(entered.cash, 0);
  const blocked = updateScaleOutTrial(null, { market: entryMarket, now: NOW, entryAllowed: false });
  assert.equal(blocked.position, null);
  const stale = updateScaleOutTrial(null, { market: { ...entryMarket, quotes: { SOL: quote(99.9, NOW - 5 * 60000) },
    candidates: [{ ...candidate, quote: { ...candidate.quote, at: NOW - 5 * 60000 } }] }, now: NOW });
  assert.equal(stale.position, null, "a stale quote never opens a position");
});

test("normalisation drops malformed state without mutating the input", () => {
  const dirty = { cash: -5, win: 3, position: { symbol: "bad symbol", entry: 1 }, trades: [{ symbol: "SOL" }, { symbol: "SOL", entry: 1, exit: 2, openedAt: NOW, closedAt: NOW + 1, net: 0.2 }] };
  const clean = normalizeScaleOutTrial(dirty);
  assert.equal(clean.cash, 50);
  assert.equal(clean.position, null);
  assert.equal(clean.trades.length, 1);
  assert.equal(clean.trades[0].net, 0.2);
  assert.equal(normalizeScaleOutTrial("kapot").position, null);
});
