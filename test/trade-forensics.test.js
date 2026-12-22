import test from "node:test";
import assert from "node:assert/strict";
import { initialLedger, observe, publish } from "../lib/paper.js";
import { summarizeForensics, tradeForensics } from "../lib/trade-forensics.js";

const signal = { symbol: "BTC", entry: 100, entryLow: 99.6, stop: 99.1, target: 105, allocation: 5, expiresAt: 100000, confirmed: true };

test("paper observe tracks the highest and lowest bid during a position and reports exit quality", () => {
  let state = publish(initialLedger(), signal, 1000);
  state = observe(state, { symbol: "BTC", at: 2000, bid: 99.7, ask: 99.8, valid: true }, 2000);
  assert.ok(state.position);
  assert.equal(state.position.highPrice, 99.8);
  state = observe(state, { symbol: "BTC", at: 3000, bid: 104, ask: 104.1, valid: true }, 3000);
  assert.equal(state.position.highPrice, 104);
  assert.equal(state.position.lowPrice, 99.7);
  state = observe(state, { symbol: "BTC", at: 4000, bid: 105, ask: 105.1, valid: true }, 4000);
  assert.equal(state.position, null);
  const closed = state.events.find((event) => event.type === "closed");
  assert.equal(closed.highPrice, 105);
  assert.equal(closed.lowPrice, 99.7);
  const forensics = tradeForensics(closed);
  assert.equal(forensics.high, 105);
  assert.equal(forensics.low, 99.7);
  assert.equal(forensics.exitQualityPct, 100);
  assert.equal(forensics.exitQuality, "goed verzilverd");
  const summary = summarizeForensics(state.events);
  assert.equal(summary.closedTrades, 1);
  assert.equal(summary.avgExitQualityPct, 100);
  assert.equal(summary.goodExits, 1);
  assert.equal(summary.recent[0].symbol, "BTC");
  assert.ok(summary.avgMfePct > 5);
  assert.ok(summary.avgMaePct <= 0);
});

test("forensics degrades cleanly for old closed events without high or low prices", () => {
  const event = { type: "closed", at: 1000, symbol: "SOL", entry: 100, price: 101, net: 0.05, reason: "target" };
  const row = tradeForensics(event);
  assert.equal(row.high, 101);
  assert.equal(row.low, 100);
  assert.equal(row.exitQualityPct, 100);
  assert.equal(tradeForensics({ type: "opened", at: 1 }), null);
  assert.equal(summarizeForensics([{ type: "opened" }]).closedTrades, 0);
});
