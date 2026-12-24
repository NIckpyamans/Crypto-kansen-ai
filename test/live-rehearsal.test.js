import test from "node:test";
import assert from "node:assert/strict";
import { buildLiveRehearsal } from "../lib/live-rehearsal.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ENV = { LIVE_TRADING_ENABLED: "1", LIVE_MAX_ORDER_EUR: "100", LIVE_CANARY_EUR: "0" };
const bookAt = (price) => ({
  symbol: "BTC",
  book: {
    bids: [
      { price: price * 0.9998, size: 5 },
      { price: price * 0.995, size: 20 }
    ],
    asks: [
      { price: price * 1.0002, size: 5 },
      { price: price * 1.005, size: 20 }
    ]
  }
});
const closedTrade = (overrides = {}) => {
  const entry = 100;
  const exit = 105;
  const units = 0.49;
  return {
    type: "closed", at: NOW - 60000, openedAt: NOW - 3600000, symbol: "BTC",
    entry, price: exit, units, net: units * exit * (1 - 0.0025) - units * entry * (1 + 0.0025),
    reason: "target", ...overrides
  };
};
const ledger = (events) => ({ events });

test("rehearsal reports insufficient data without closed paper trades", () => {
  const result = buildLiveRehearsal({ ledger: ledger([]), orderBook: bookAt(100), env: ENV, now: NOW });
  assert.equal(result.verdict, "onvoldoende_data");
  assert.equal(result.ready, false);
  assert.equal(result.liveAllowed, true);
  assert.equal(result.orderPlaced, false);
  assert.equal(result.totals.n, 0);
  assert.ok(result.checks.some((check) => check.id === "data" && check.ok === false));
});

test("rehearsal marks a missing order book as unavailable instead of inventing depth", () => {
  const result = buildLiveRehearsal({ ledger: ledger([closedTrade()]), orderBook: null, quote: { symbol: "BTC", bid: 100, ask: 100.1 }, env: ENV, now: NOW });
  assert.equal(result.verdict, "onvoldoende_data");
  assert.equal(result.ready, false);
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0].status, "onbeschikbaar");
  assert.equal(result.trades[0].liveNet, null);
  assert.equal(result.totals.rehearsed, 0);
  assert.equal(result.totals.unavailable, 1);
  assert.ok(result.checks.find((check) => check.id === "book").ok === false);
});

test("profitable paper trade passes rehearsal when fees and stress stay positive", () => {
  const trade = closedTrade({ entry: 100, price: 104, units: 0.49 });
  const result = buildLiveRehearsal({ ledger: ledger([trade]), orderBook: bookAt(104), env: ENV, now: NOW });
  assert.equal(result.verdict, "geslaagd");
  assert.equal(result.ready, true);
  assert.equal(result.totals.n, 1);
  assert.equal(result.totals.rehearsed, 1);
  assert.ok(result.totals.rehearsalNetEur > 0);
  assert.ok(result.totals.stressNetEur > 0);
  assert.ok(result.totals.paperNetEur > 0);
  assert.equal(result.trades[0].status, "nagebootst");
  assert.ok(result.trades[0].slippagePct >= 0);
  assert.equal(result.liveAllowed, true);
  assert.equal(result.orderPlaced, false);
});

test("high stress cost turns a thin profit into attention", () => {
  const trade = closedTrade({ entry: 100, price: 100.45, units: 0.49 });
  const result = buildLiveRehearsal({ ledger: ledger([trade]), orderBook: bookAt(100.45), env: ENV, now: NOW });
  assert.equal(result.liveAllowed, true);
  assert.equal(result.ready, false);
  assert.ok(["aandacht", "geblokkeerd"].includes(result.verdict));
  assert.ok(result.totals.stressNetEur < 0);
  assert.ok(result.checks.find((check) => check.id === "stress").ok === false);
});

test("LIVE_TRADING_ENABLED is required before the rehearsal is ready", () => {
  const trade = closedTrade({ entry: 100, price: 104, units: 0.49 });
  const blocked = buildLiveRehearsal({ ledger: ledger([trade]), orderBook: bookAt(104), env: {}, now: NOW });
  assert.equal(blocked.liveAllowed, false);
  assert.equal(blocked.ready, false);
  assert.equal(blocked.verdict, "geblokkeerd");
  assert.equal(blocked.orderPlaced, false);
  assert.ok(blocked.totals.rehearsalNetEur > 0);
  assert.ok(blocked.checks.find((check) => check.id === "master").ok === false);
});

test("rehearsal respects symbol filter, max order cap and minimum order size", () => {
  const btc = closedTrade({ entry: 100, price: 104, units: 0.49 });
  const eth = closedTrade({ symbol: "ETH", entry: 20, price: 21, units: 2.4 });
  const filtered = buildLiveRehearsal({ ledger: ledger([btc, eth]), orderBook: bookAt(104), quote: { symbol: "BTC", bid: 104, ask: 104.1 }, env: ENV, now: NOW });
  assert.equal(filtered.trades.length, 1);
  assert.equal(filtered.trades[0].symbol, "BTC");
  const capped = buildLiveRehearsal({ ledger: ledger([btc]), orderBook: bookAt(104), env: { ...ENV, LIVE_MAX_ORDER_EUR: "10" }, now: NOW });
  assert.equal(capped.verdict, "geblokkeerd");
  assert.equal(capped.ready, false);
  assert.ok(capped.checks.find((check) => check.id === "order_cap").ok === false);
  const minSize = buildLiveRehearsal({ ledger: ledger([btc]), orderBook: { ...bookAt(104), marketInfo: { minOrderInQuoteAsset: 100 } }, env: ENV, now: NOW });
  assert.equal(minSize.verdict, "geblokkeerd");
  assert.ok(minSize.checks.find((check) => check.id === "min_order").ok === false);
});

test("rehearsal only uses the last eight closed trades", () => {
  const events = Array.from({ length: 12 }, (_, index) => closedTrade({ at: NOW - (index + 1) * 60000, openedAt: NOW - 7200000 - index * 60000 }));
  const result = buildLiveRehearsal({ ledger: ledger(events), orderBook: bookAt(105), env: ENV, now: NOW });
  assert.equal(result.totals.n, 8);
  assert.equal(result.trades.length, 8);
  assert.equal(result.orderPlaced, false);
});
