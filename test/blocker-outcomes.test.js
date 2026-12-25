import test from "node:test";
import assert from "node:assert/strict";
import {
  BLOCKER_OUTCOME_HORIZONS, blockerOutcomeCandleSymbols, fetchBlockerOutcomeCandles,
  normalizeBlockerOutcomes, summarizeBlockerOutcomes, updateBlockerOutcomes
} from "../lib/blocker-outcomes.js";

const T0 = Date.parse("2026-12-22T08:00:00Z");
const HOUR = 3600000;
const BAR = 5 * 60 * 1000;
const marketAt = (mid) => ({ health: { entryReady: true }, candidates: [], quotes: { BTC: { mid, bid: mid - 1, ask: mid + 1, stale: false } } });
const state = { cash: 50, cadence: { ready: true } };
const barsOf = (count, shape = () => ({ high: 100.5, low: 99.5 })) => Array.from({ length: count }, (_, index) => {
  const { high, low } = shape(index);
  return [T0 + index * BAR, 100, high, low, 100, 10];
});
const pathFor = (bars) => {
  const first = updateBlockerOutcomes(null, { market: marketAt(100), state, now: T0 });
  const at24h = updateBlockerOutcomes(first.blockerOutcomes, { market: marketAt(100), state,
    now: T0 + 24 * HOUR + 1000, published: true, blockerCandles: { BTC: bars } });
  return summarizeBlockerOutcomes(at24h.blockerOutcomes).items[0].horizons["24h"].path;
};

test("a blocked entry is followed at 1, 4 and 24 hours and scored net of return costs", () => {
  const first = updateBlockerOutcomes(null, { market: marketAt(100), state, now: T0 });
  assert.equal(first.added, 1);
  assert.deepEqual(first.blockerOutcomes.pending[0], { code: "no-candidates", symbol: "BTC", price: 100, at: T0, returns: {} });

  const repeat = updateBlockerOutcomes(first.blockerOutcomes, { market: marketAt(90), state, now: T0 + 60000, published: true });
  assert.equal(repeat.added, 0, "the same block is not recorded again within four hours");

  const at1h = updateBlockerOutcomes(repeat.blockerOutcomes, { market: marketAt(90), state, now: T0 + HOUR + 1000, published: true });
  assert.equal(at1h.resolved, 1);
  assert.equal(at1h.blockerOutcomes.pending[0].returns["1h"], -10);

  const at4h = updateBlockerOutcomes(at1h.blockerOutcomes, { market: marketAt(80), state, now: T0 + 4 * HOUR + 2000, published: true });
  assert.equal(at4h.resolved, 1);
  assert.equal(at4h.blockerOutcomes.pending[0].returns["4h"], -20);

  const at24h = updateBlockerOutcomes(at4h.blockerOutcomes, { market: marketAt(110), state, now: T0 + 24 * HOUR + 3000, published: true });
  assert.equal(at24h.resolved, 1);
  assert.equal(at24h.blockerOutcomes.pending.length, 0, "the complete observation leaves the pending list");
  const summary = summarizeBlockerOutcomes(at24h.blockerOutcomes);
  assert.equal(summary.items.length, 1);
  const item = summary.items[0];
  assert.equal(item.code, "no-candidates");
  assert.equal(item.label, "geen kandidaat in scanvenster");
  assert.equal(item.n, 3);
  assert.equal(item.horizons["1h"].meanNetPct, -10.5);
  assert.equal(item.horizons["4h"].meanNetPct, -20.5);
  assert.equal(item.horizons["24h"].meanNetPct, 9.5);
  assert.equal(item.horizons["24h"].missed, 1);
  assert.equal(item.horizons["1h"].avoided, 1);
  assert.equal(item.meanNetPct, -7.17);
  assert.equal(item.verdict, "vermijdt verlies");
  assert.equal(item.horizons["24h"].path.n, 0);
  assert.equal(item.horizons["24h"].path.missing, 1, "without candle input the path is counted as missing");
  assert.deepEqual(summary.horizons.map((horizon) => horizon.key), ["1h", "4h", "24h"]);
  assert.equal(BLOCKER_OUTCOME_HORIZONS.length, 3);
});

test("the 24-hour path records the highest rise, largest drop and whether target or stop was hit first", () => {
  const targetFirst = pathFor(barsOf(288, (i) => i === 0 ? { high: 106, low: 99.5 }
    : i === 2 ? { high: 108, low: 99 } : { high: 100.5, low: 99.5 }));
  assert.deepEqual(targetFirst, { n: 1, missing: 0, avgMaxRisePct: 8, avgMaxDropPct: -1,
    targetFirst: 1, stopFirst: 0, bothFirst: 0, noHit: 0, targetFirstPct: 100, stopFirstPct: 0 });

  const stopFirst = pathFor(barsOf(288, (i) => i === 0 ? { high: 102, low: 98.5 }
    : i === 1 ? { high: 107, low: 99.5 } : { high: 100.5, low: 99.5 }));
  assert.equal(stopFirst.stopFirst, 1);
  assert.equal(stopFirst.targetFirst, 0);
  assert.equal(stopFirst.avgMaxRisePct, 7);
  assert.equal(stopFirst.avgMaxDropPct, -1.5);
  assert.equal(stopFirst.stopFirstPct, 100);

  const both = pathFor(barsOf(288, (i) => i === 0 ? { high: 106, low: 98 } : { high: 100.5, low: 99.5 }));
  assert.equal(both.bothFirst, 1, "both levels in one 5m candle cannot be ordered");
  assert.equal(both.targetFirst, 0);
  assert.equal(both.stopFirst, 0);

  const neither = pathFor(barsOf(288, () => ({ high: 101, low: 99.5 })));
  assert.equal(neither.noHit, 1);
  assert.equal(neither.avgMaxRisePct, 1);
  assert.equal(neither.avgMaxDropPct, -0.5);
});

test("the 24-hour path uses only complete 5m candles inside the window after the block", () => {
  const bars = [
    [T0 - BAR, 100, 300, 1, 100, 10],
    ...barsOf(288, () => ({ high: 101, low: 99.5 })),
    [T0 + 24 * HOUR, 100, 300, 1, 100, 10]
  ];
  const path = pathFor(bars);
  assert.equal(path.avgMaxRisePct, 1, "a spike before the block is ignored");
  assert.equal(path.avgMaxDropPct, -0.5, "a spike after the 24-hour window is ignored");
  assert.equal(path.noHit, 1);
});

test("candle input is only requested for blockers whose 24-hour path is due", async () => {
  const first = updateBlockerOutcomes(null, { market: marketAt(100), state, now: T0 });
  assert.deepEqual(blockerOutcomeCandleSymbols(first.blockerOutcomes, T0 + 23 * HOUR), []);
  assert.deepEqual(blockerOutcomeCandleSymbols(first.blockerOutcomes, T0 + 24 * HOUR + 1), ["BTC"]);
  const urls = [];
  const fetched = await fetchBlockerOutcomeCandles(["BTC", "ETH", "BTC", "bad!"], { fetcher: async (url) => {
    urls.push(url);
    if (url.includes("ETH")) throw Error("source down");
    return { ok: true, status: 200, json: async () => [[T0, 100, 101, 99, 100, 5]] };
  } });
  assert.equal(urls.length, 2, "duplicate and invalid symbols are dropped");
  assert.equal(fetched.BTC.length, 1);
  assert.equal(fetched.ETH, undefined, "one failed symbol does not block the others");
});

test("a published entry, open position or non-ready market is not counted as a blocked entry", () => {
  const published = updateBlockerOutcomes(null, { market: marketAt(100), state, now: T0, published: true });
  assert.equal(published.added, 0);
  const open = updateBlockerOutcomes(null, { market: marketAt(100), state: { ...state, position: { symbol: "SOL" } }, now: T0 });
  assert.equal(open.added, 0);
  const notReady = updateBlockerOutcomes(null, { market: { ...marketAt(100), health: { entryReady: false } }, state, now: T0 });
  assert.equal(notReady.added, 0);
  const paused = updateBlockerOutcomes(null, { market: marketAt(100), state: { ...state, paused: true }, now: T0 });
  assert.equal(paused.added, 0);
});

test("normalisation drops malformed entries and keeps the structure stable", () => {
  const dirty = normalizeBlockerOutcomes({
    updatedAt: "x",
    pending: [{ code: "no-candidates", symbol: "btc", price: 100, at: T0, returns: { "1h": 1, "7d": 4 } },
      { code: "BAD CODE!", symbol: "BTC", price: 100, at: T0 }, { code: "wide-spread", symbol: "SOL", price: 0, at: T0 }],
    stats: { "wide-spread": { "1h": { n: 2, sumReturnPct: 3, sumNetPct: 2, avoided: 1, missed: 1 }, "7d": { n: 5 } }, "bad key": {} },
    last: { "no-candidates|BTC": T0, bad: "x" }
  });
  assert.equal(dirty.updatedAt, null);
  assert.equal(dirty.pending.length, 1);
  assert.equal(dirty.pending[0].symbol, "BTC");
  assert.deepEqual(dirty.pending[0].returns, { "1h": 1 });
  assert.equal(dirty.stats["wide-spread"]["7d"], undefined);
  assert.equal(dirty.stats["bad key"], undefined);
  assert.deepEqual(dirty.last, { "no-candidates|BTC": T0 });
  assert.equal(normalizeBlockerOutcomes("kapot").pending.length, 0);
});
