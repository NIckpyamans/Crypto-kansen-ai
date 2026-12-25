import test from "node:test";
import assert from "node:assert/strict";
import { BENCHMARK_HURDLE_SYMBOLS, benchmarkHurdle, fetchBenchmarkHurdle, paperReturnPct } from "../lib/benchmark-hurdle.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const DAY = 86400000;
const startedAt = NOW - 8 * DAY;
const candles = (from = 100, to = 101) => Array.from({ length: 9 }, (_, i) => {
  const close = from + ((to - from) * i) / 8;
  return [startedAt + i * DAY, String(close), String(close), String(close), String(close), "10"];
});
const response = (body) => ({ ok: true, status: 200, json: async () => body });

test("the benchmark hurdle compares paper return after costs with cash, BTC and the basket", () => {
  const winning = benchmarkHurdle({ paperRoiPct: 4, benchmarks: { btcPct: 2, basketPct: 1 }, startedAt, now: NOW });
  assert.equal(winning.available, true);
  assert.equal(winning.passed, true);
  assert.equal(winning.excessVsCashPct, 4);
  assert.equal(winning.excessVsBtcPct, 2);
  assert.equal(winning.excessVsBasketPct, 3);
  assert.deepEqual(winning.blockers, []);

  const belowBtc = benchmarkHurdle({ paperRoiPct: 1.5, benchmarks: { btcPct: 2, basketPct: 1 }, startedAt, now: NOW });
  assert.equal(belowBtc.passed, false);
  assert.ok(belowBtc.blockers.some((blocker) => blocker.code === "underperforms_btc"));
  const negative = benchmarkHurdle({ paperRoiPct: -1, benchmarks: { btcPct: 0, basketPct: 0 }, startedAt, now: NOW });
  assert.ok(negative.blockers.some((blocker) => blocker.code === "underperforms_cash"));
  const short = benchmarkHurdle({ paperRoiPct: 4, benchmarks: { btcPct: 2, basketPct: 1 }, startedAt: NOW - 2 * DAY, now: NOW });
  assert.ok(short.blockers.some((blocker) => blocker.code === "evidence_period_too_short"));
  const missing = benchmarkHurdle({ paperRoiPct: 4, benchmarks: {}, startedAt, now: NOW });
  assert.ok(missing.blockers.some((blocker) => blocker.code === "benchmark_unavailable"));
});

test("benchmark hurdle reads daily candles once for each benchmark symbol and never sends a write", async () => {
  const urls = [];
  const fetcher = async (url, init) => {
    assert.equal(init.method, "GET");
    urls.push(url);
    return response(url.includes("BTC-EUR") ? candles(100, 101) : candles(100, 100.5));
  };
  const state = { initialCash: 50, realized: 2, startedAt,
    events: Array.from({ length: 30 }, () => ({ type: "closed", net: 2 / 30 })) };
  const result = await fetchBenchmarkHurdle({ state, now: NOW, fetcher });
  assert.equal(urls.length, BENCHMARK_HURDLE_SYMBOLS.length);
  assert.ok(urls.every((url) => url.includes("candles?interval=1d")));
  assert.equal(paperReturnPct(state), 4);
  assert.equal(result.available, true);
  assert.equal(result.btcPct, 1);
  assert.ok(result.basketPct > 0);
  assert.equal(result.passed, true);
  assert.equal(result.spanDays, 8);
});
