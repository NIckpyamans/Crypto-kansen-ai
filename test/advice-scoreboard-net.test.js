import test from "node:test";
import assert from "node:assert/strict";
import { SCOREBOARD_COST_PCT, scoreGroupForScore, summarizeScoreboard, updateScoreboard } from "../lib/advice-scoreboard.js";

const T0 = Date.parse("2026-12-22T10:00:00Z");
const MIN = 60000;
const quotesAt = (mid) => new Map([["SOL", { symbol: "SOL", bid: mid - 0.01, ask: mid + 0.01, mid, stale: false }]]);
const advice = {
  buyAdvices: [{ advice: "KOOP", symbol: "SOL", score: 82 }],
  sellAdvices: [{ advice: "VERKOOP", symbol: "SOL", score: 28 }]
};

test("scoreboard tracks net returns after round-trip costs and calibrates score groups", () => {
  assert.equal(scoreGroupForScore(0), "0-39");
  assert.equal(scoreGroupForScore(39.9), "0-39");
  assert.equal(scoreGroupForScore(45), "40-54");
  assert.equal(scoreGroupForScore(62), "55-69");
  assert.equal(scoreGroupForScore(100), "70-100");
  assert.equal(scoreGroupForScore(null), null);
  assert.equal(SCOREBOARD_COST_PCT, 0.5);

  const first = updateScoreboard(null, { advice, quotes: quotesAt(100), selected: "SOL", now: T0 });
  assert.equal(first.added, 2);
  assert.ok(first.scoreboard.pending.every((item) => item.scoreGroup));
  assert.deepEqual(first.scoreboard.pending.map((item) => `${item.key}:${item.scoreGroup}`).sort(),
    ["KOOP:70-100", "VERKOOP:0-39"]);

  const resolved = updateScoreboard(first.scoreboard, { quotes: quotesAt(101), now: T0 + 15 * MIN + MIN });
  assert.equal(resolved.resolved, 2);
  const summary = summarizeScoreboard(resolved.scoreboard);
  const koopNet = summary.net.advice.find((row) => row.key === "KOOP").horizons["15m"];
  assert.equal(koopNet.n, 1);
  assert.equal(koopNet.meanPct, 1);
  assert.equal(koopNet.meanNetPct, 0.5, "1% move minus 0.5% costs");
  assert.equal(koopNet.hitRate, 100);
  const sellNet = summary.net.advice.find((row) => row.key === "VERKOOP").horizons["15m"];
  assert.equal(sellNet.meanNetPct, 0.5, "raw price return minus 0.5% costs; the direction is scored by hitRate");
  assert.equal(sellNet.hitRate, 0, "a down advice is wrong when the price rises");

  const high = summary.calibration.find((group) => group.id === "70-100").horizons["15m"];
  assert.equal(high.n, 1);
  assert.equal(high.meanNetPct, 0.5);
  assert.equal(high.hitRate, 100);
  const low = summary.calibration.find((group) => group.id === "0-39").horizons["15m"];
  assert.equal(low.n, 1);
  assert.equal(low.meanNetPct, 0.5);
  assert.equal(low.hitRate, 0);
  assert.equal(summary.calibration.find((group) => group.id === "40-54").horizons["15m"], null);
  assert.match(summary.calibrationNote, /0,5%/);
});
