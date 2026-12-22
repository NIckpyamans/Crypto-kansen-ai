import test from "node:test";
import assert from "node:assert/strict";
import { summarizeScoreboard, updateScoreboard } from "../lib/advice-scoreboard.js";

const T0 = Date.parse("2026-12-22T10:00:00Z");
const MIN = 60000, HOUR = 3600000;
const quotesAt = (mid) => new Map([["SOL", { symbol: "SOL", mid, bid: mid - 0.01, ask: mid + 0.01, stale: false }]]);
const adviceWith = (levels, price) => ({ buyAdvices: [{ advice: "KOOP", symbol: "SOL", score: 72, levels }], sellAdvices: [] });

test("advice levels record which boundary was reached first and net return after costs", () => {
  const first = updateScoreboard(null, { advice: adviceWith({ stop: 95, target: 108 }, 100), quotes: quotesAt(100), selected: "SOL", now: T0 });
  assert.equal(first.added, 1);
  assert.equal(first.scoreboard.pending[0].stop, 95);
  assert.equal(first.scoreboard.pending[0].target, 108);

  // First observation reaches its target.
  const hit = updateScoreboard(first.scoreboard, { quotes: quotesAt(109), now: T0 + 15 * MIN + 1000 });
  const targetItem = hit.scoreboard.pending.find((item) => item.at === T0);
  assert.equal(targetItem.levelOutcome, "target");
  assert.equal(targetItem.levelPrice, 108);
  assert.equal(targetItem.levelReturnPct, 7.5);

  // A second snapshot only arrives after the four-hour repeat window and is invalidated by its stop.
  const second = updateScoreboard(hit.scoreboard, { advice: adviceWith({ stop: 100, target: 120 }, 109), quotes: quotesAt(109), now: T0 + 4 * HOUR + 1000 });
  assert.equal(second.added, 1);
  const stopped = updateScoreboard(second.scoreboard, { quotes: quotesAt(94), now: T0 + 4 * HOUR + 16 * MIN });
  const stoppedItem = stopped.scoreboard.pending.find((item) => item.at === T0 + 4 * HOUR + 1000);
  assert.equal(stoppedItem.levelOutcome, "invalidated");
  assert.equal(stoppedItem.levelPrice, 100);
  assert.equal(stoppedItem.levelReturnPct, -8.7569);

  // A third snapshot never reaches either boundary within 24 hours: unresolved.
  const third = updateScoreboard(stopped.scoreboard, { advice: adviceWith({ stop: 90, target: 110 }, 94), quotes: quotesAt(94), now: T0 + 8 * HOUR + 2000 });
  assert.equal(third.added, 1);
  const unresolved = updateScoreboard(third.scoreboard, { quotes: quotesAt(100), now: T0 + 32 * HOUR + 3000 });
  const levels = summarizeScoreboard(unresolved.scoreboard).levels;
  const koop = levels.advice.find((row) => row.key === "KOOP");
  assert.equal(koop.n, 3);
  assert.equal(koop.target, 1);
  assert.equal(koop.invalidated, 1);
  assert.equal(koop.unresolved, 1);
  assert.equal(koop.targetRatePct, 50);
  assert.equal(koop.avgTargetNetPct, 7.5);
  assert.equal(koop.avgInvalidatedNetPct, -8.76);
  assert.equal(levels.pending, 0);
});

test("advice without valid stop and target levels keeps the old scoreboard behaviour", () => {
  const invalid = updateScoreboard(null, { advice: adviceWith({ stop: 105, target: 90 }, 100), quotes: quotesAt(100), selected: "SOL", now: T0 });
  assert.equal(invalid.added, 1);
  assert.equal(invalid.scoreboard.pending[0].stop, undefined);
  assert.equal(invalid.scoreboard.pending[0].target, undefined);
  const resolved = updateScoreboard(invalid.scoreboard, { quotes: quotesAt(101), now: T0 + 24 * HOUR + 1000 });
  const summary = summarizeScoreboard(resolved.scoreboard);
  assert.equal(summary.recent[0].levelOutcome, undefined);
  assert.equal(summary.levels.advice.find((row) => row.key === "KOOP").n, 0);
  assert.equal(summary.levels.pending, 0);
});
