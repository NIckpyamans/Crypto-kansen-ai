import test from "node:test";
import assert from "node:assert/strict";
import { finishTrial, initialLedger, observe, publish, startTrial } from "../lib/paper.js";

const signal = { symbol: "BTC", entry: 100, entryLow: 99.6, stop: 99.1, target: 105, allocation: 5, expiresAt: 100000, confirmed: true };

test("protected holdings and excessive risk cannot open", () => {
  assert.throws(() => publish(initialLedger(), { ...signal, symbol: "XRP" }, 1000));
  assert.throws(() => publish(initialLedger(), { ...signal, stop: 98 }, 1000));
});

test("no retrospective fill, stale quote or unconfirmed activation", () => {
  const state = publish(initialLedger(), signal, 1000);
  assert.equal(observe(state, { symbol: "BTC", at: 1000, bid: 99.8, ask: 99.9, valid: true }, 1001).position, null);
  assert.equal(observe(state, { symbol: "BTC", at: 1001, bid: 99.8, ask: 99.9, valid: true }, 92000).position, null);
  assert.equal(observe(state, { symbol: "BTC", at: 1001, bid: 99.8, ask: 99.9, valid: false }, 1001).pending, null);
});

test("target closes at current bid and exit is idempotent", () => {
  let state = publish(initialLedger(), signal, 1000);
  state = observe(state, { symbol: "BTC", at: 2000, bid: 99.7, ask: 99.8, valid: true }, 2000);
  assert.ok(state.position);
  state = observe(state, { symbol: "BTC", at: 3000, bid: 105, ask: 105.1, valid: true }, 3000);
  assert.ok(state.realized > 0.1);
  assert.equal(state.wins, 1);
  assert.deepEqual(observe(state, { symbol: "BTC", at: 4000, bid: 105, ask: 105.1, valid: true }, 4000), state);
});

test("seven day review pauses and never enables live trading", () => {
  const started = startTrial(initialLedger(), 1000);
  const reviewed = finishTrial(started, started.endsAt);
  assert.equal(reviewed.paused, true);
  assert.equal(reviewed.review.liveEligible, false);
});

test("week review waits for an open paper position to receive an exit quote", () => {
  let state = startTrial(initialLedger(), 1000);
  state = publish(state, { ...signal, expiresAt: 20000 }, 1000);
  state = observe(state, { symbol: "BTC", at: 2000, bid: 99.7, ask: 99.8, valid: true }, 2000);
  const atEnd = finishTrial(state, state.endsAt);
  assert.equal(atEnd.paused, false);
  assert.equal(atEnd.reviewedAt, null);
  assert.ok(atEnd.position);
});

test("paper profits can be reinvested while retaining the two percent risk limit", () => {
  const state = { ...initialLedger(), cash: 5.2 };
  const reinvested = publish(state, { ...signal, allocation: 5.2 }, 1000);
  assert.equal(reinvested.pending.allocation, 5.2);
  assert.ok(reinvested.pending.estimatedLoss <= state.cash * 0.02);
});
