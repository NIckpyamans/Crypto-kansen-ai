import test from "node:test";
import assert from "node:assert/strict";
import { ema, normalizeCandles, rsi, summarizeTimeFrame } from "../lib/technical.js";

function candles(count = 80) {
  return Array.from({ length: count }, (_, index) => [
    1000 + index,
    100 + index,
    102 + index,
    99 + index,
    101 + index,
    1000 + index * 10
  ]);
}

test("sorts candles and calculates indicators", () => {
  const rows = candles().reverse();
  assert.equal(normalizeCandles(rows)[0].timestamp, 1000);
  assert.ok(ema(normalizeCandles(rows).map((row) => row.close), 20) > 0);
  assert.equal(rsi(normalizeCandles(rows).map((row) => row.close)), 100);
});

test("requires enough candles for a timeframe", () => {
  assert.equal(summarizeTimeFrame(candles(20)).available, false);
  assert.equal(summarizeTimeFrame(candles(80)).available, true);
});
