import test from "node:test";
import assert from "node:assert/strict";
import { liveCaps, liveCanaryEur, liveEvidence } from "../lib/live.js";
import { depthRequired, preTradeDepth } from "../lib/live-entry-guard.js";
import { liveSpendableEur } from "../lib/risk-preview.js";

test("live defaults are safe without configuration and can only be relaxed explicitly", () => {
  const caps = liveCaps({});
  assert.equal(caps.maxOrderEur, 25);
  assert.equal(caps.maxExposurePct, 0.5);
  assert.equal(liveSpendableEur(100, caps), 25);
  assert.equal(liveCanaryEur({}), 10);
  assert.equal(liveCanaryEur({ LIVE_CANARY_EUR: "0" }), null);
  assert.equal(liveCanaryEur({ LIVE_CANARY_EUR: "off" }), null);
  assert.equal(liveCanaryEur({ LIVE_CANARY_EUR: "5" }), 5);
  assert.equal(liveCanaryEur({ LIVE_CANARY_EUR: "invalid" }), 10);
  assert.equal(liveCaps({ LIVE_MAX_ORDER_EUR: "100", LIVE_MAX_EXPOSURE_PCT: "100" }).maxOrderEur, 100);
  assert.equal(liveCaps({ LIVE_MAX_ORDER_EUR: "0.5" }).maxOrderEur, 0.5);
});

test("depth is required by default and a missing order book blocks a buy", async () => {
  assert.equal(depthRequired({}), true);
  assert.equal(depthRequired({ LIVE_DEPTH_REQUIRED: "1" }), true);
  assert.equal(depthRequired({ LIVE_DEPTH_REQUIRED: "0" }), false);
  const failed = await preTradeDepth({ marketId: "BTC-EUR", side: "buy", amountQuote: 10, env: {}, fetcher: async () => { throw Error("book_offline"); }, now: 1 });
  assert.equal(failed.available, false);
  assert.equal(failed.required, true);
  assert.equal(failed.ok, false);
  const relaxed = await preTradeDepth({ marketId: "BTC-EUR", side: "buy", amountQuote: 10, env: { LIVE_DEPTH_REQUIRED: "0" }, fetcher: async () => { throw Error("book_offline"); }, now: 1 });
  assert.equal(relaxed.ok, true);
  assert.equal(relaxed.required, false);
});

test("profit evidence needs 30 closed trades over at least 7 days with a positive 95% band", () => {
  const HOUR = 3600000;
  const events = (n, stepHours) => Array.from({ length: n }, (_, i) => ({ type: "closed", at: 1000 + i * stepHours * HOUR, net: 0.1 }));
  const tooFew = liveEvidence({ events: events(29, 6) });
  assert.equal(tooFew.passed, false);
  assert.equal(tooFew.closedTrades, 29);
  const tooShort = liveEvidence({ events: events(30, 1) });
  assert.equal(tooShort.passed, false);
  assert.ok(tooShort.spanDays > 1.2 && tooShort.spanDays < 1.3);
  const complete = liveEvidence({ events: events(30, 6) });
  assert.equal(complete.passed, true);
  assert.ok(complete.spanDays >= 7);
});
