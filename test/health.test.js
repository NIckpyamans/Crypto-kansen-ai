import test from "node:test";
import assert from "node:assert/strict";
import { classifyMarketHealth } from "../lib/health.js";

const healthy = () => ({ technical: { available: true } });
const stale = () => ({ technical: { available: false, fiveMinute: { available: false, reason: "stale_candles", closedAt: 123 } } });

test("a stale candidate is reported without making a healthy market scan globally unhealthy", () => {
  const result = classifyMarketHealth({ coreReady: true, tracked: { BTC: healthy(), ALT: stale() },
    quotes: { BTC: { ask: 1 }, ALT: { ask: 1 } }, shortlist: [{ symbol: "ALT" }] });
  assert.equal(result.ok, true);
  assert.equal(result.entryReady, true);
  assert.deepEqual(result.candidateCoverage.unavailable, ["ALT"]);
  assert.deepEqual(result.failedFrames, [{ symbol: "ALT", interval: "fiveMinute", reason: "stale_candles", count: null, closedAt: 123, error: null }]);
});

test("an unavailable tracked position or BTC keeps the scan unhealthy", () => {
  const tracked = { BTC: healthy(), OPEN: stale() };
  const quotes = { BTC: { ask: 1 }, OPEN: { ask: 1 } };
  const position = classifyMarketHealth({ coreReady: true, tracked, quotes, trackedSymbols: ["OPEN"] });
  assert.equal(position.ok, false);
  assert.deepEqual(position.missingCritical, ["OPEN"]);
  const btc = classifyMarketHealth({ coreReady: false, tracked, quotes, trackedSymbols: ["OPEN"] });
  assert.equal(btc.entryReady, false);
  assert.equal(btc.ok, false);
});
