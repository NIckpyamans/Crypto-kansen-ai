import test from "node:test";
import assert from "node:assert/strict";
import {
  SCOREBOARD_ADVICE_KEYS, normalizeScoreboard, summarizeScoreboard, updateScoreboard
} from "../lib/advice-scoreboard.js";

const T0 = Date.parse("2026-12-22T10:00:00Z");
const MIN = 60000, HOUR = 3600000;
const quotesAt = (mid, extra = {}) => new Map([["SOL", { symbol: "SOL", mid, bid: mid - 0.01, ask: mid + 0.01, stale: false, ...extra }]]);
const advice = { buyAdvices: [{ advice: "KOOP", symbol: "SOL" }], sellAdvices: [{ advice: "VERKOOP", symbol: "SOL" }] };
const collaboration = { teams: [{ id: "markt", score: 70 }, { id: "kans", score: 50 }, { id: "risico", score: 30 }] };

test("the scoreboard captures advice and team snapshots, resolves four horizons and reports hit rates", () => {
  const first = updateScoreboard(null, { advice, collaboration, quotes: quotesAt(100), selected: "SOL", now: T0 });
  assert.equal(first.changed, true);
  assert.equal(first.added, 4, "KOOP, VERKOOP, team omhoog and team omlaag are captured; neutral Kans is skipped");
  assert.equal(first.scoreboard.pending.length, 4);
  assert.deepEqual(first.scoreboard.pending.map((item) => `${item.group}:${item.key}:${item.direction}`),
    ["advice:VERKOOP:down", "advice:KOOP:up", "team:markt:up", "team:risico:down"]);

  const repeated = updateScoreboard(first.scoreboard, { advice, collaboration, quotes: quotesAt(101), selected: "SOL", now: T0 + 5 * MIN });
  assert.equal(repeated.added, 0);
  assert.equal(repeated.changed, false, "the same advice and team direction are not recorded again within four hours");

  const at15 = updateScoreboard(first.scoreboard, { quotes: quotesAt(102), now: T0 + 15 * MIN + MIN });
  assert.equal(at15.resolved, 4);
  assert.equal(at15.scoreboard.pending.length, 4);
  let summary = summarizeScoreboard(at15.scoreboard);
  const koop15 = summary.advice.find((row) => row.key === "KOOP").horizons["15m"];
  assert.deepEqual(koop15, { n: 1, meanPct: 2, good: 1, bad: 0, decided: 1, hitRate: 100 });
  assert.equal(summary.teams.find((row) => row.id === "markt").horizons["15m"].hitRate, 100);
  assert.equal(summary.teams.find((row) => row.id === "risico").horizons["15m"].hitRate, 0, "a falling price misses a down team");
  assert.equal(summary.teams.find((row) => row.id === "kans").horizons["15m"], null);

  const at1h = updateScoreboard(at15.scoreboard, { quotes: quotesAt(99), now: T0 + HOUR + MIN });
  assert.equal(at1h.resolved, 4);
  const koop1h = summarizeScoreboard(at1h.scoreboard).advice.find((row) => row.key === "KOOP").horizons["1h"];
  assert.deepEqual(koop1h, { n: 1, meanPct: -1, good: 0, bad: 1, decided: 1, hitRate: 0 });
  const sell1h = summarizeScoreboard(at1h.scoreboard).advice.find((row) => row.key === "VERKOOP").horizons["1h"];
  assert.equal(sell1h.hitRate, 100, "a falling price hits a VERKOOP advice");

  const at4h = updateScoreboard(at1h.scoreboard, { quotes: quotesAt(100), now: T0 + 4 * HOUR + MIN });
  assert.equal(at4h.resolved, 4);
  const flat = summarizeScoreboard(at4h.scoreboard).advice.find((row) => row.key === "KOOP").horizons["4h"];
  assert.deepEqual(flat, { n: 1, meanPct: 0, good: 0, bad: 1, decided: 1, hitRate: 0 }, "an unchanged price is measured and misses a directional advice");

  const at24h = updateScoreboard(at4h.scoreboard, { quotes: quotesAt(101), now: T0 + 24 * HOUR + MIN });
  assert.equal(at24h.resolved, 4);
  assert.equal(at24h.scoreboard.pending.length, 0);
  summary = summarizeScoreboard(at24h.scoreboard);
  assert.equal(summary.updatedAt, T0 + 24 * HOUR + MIN);
  assert.equal(summary.recent.length, 4);
  assert.deepEqual(summary.recent[0], { group: "team", key: "risico", label: "Risico en uitstap", symbol: "SOL", direction: "down", at: T0,
    returns: { "15m": 2, "1h": -1, "4h": 0, "24h": 1 } });
  assert.equal(summary.advice.find((row) => row.key === "KOOP").horizons["24h"].hitRate, 100);
  assert.equal(summary.advice.find((row) => row.key === "KOOP").horizons["24h"].meanPct, 1);
  assert.equal(summary.advice.find((row) => row.key === "VERKOOP").horizons["24h"].hitRate, 0);
  assert.equal(summary.advice.length, 7);
  assert.deepEqual(summary.advice.map((row) => row.key), [...SCOREBOARD_ADVICE_KEYS]);
  assert.deepEqual(summary.horizons.map((horizon) => horizon.label), ["15 min", "1 uur", "4 uur", "24 uur"]);
});

test("neutral advice records a price outcome without a good or bad verdict", () => {
  const neutral = { buyAdvices: [{ advice: "WACHT", symbol: "SOL" }, { advice: "GEBLOKKEERD", symbol: "SOL" }], sellAdvices: [] };
  const captured = updateScoreboard(null, { advice: neutral, quotes: quotesAt(100), selected: "SOL", now: T0 });
  assert.equal(captured.added, 2);
  assert.ok(captured.scoreboard.pending.every((item) => item.direction === "neutral"));
  const resolved = updateScoreboard(captured.scoreboard, { quotes: quotesAt(105), now: T0 + 15 * MIN + MIN });
  const summary = summarizeScoreboard(resolved.scoreboard);
  for (const key of ["WACHT", "GEBLOKKEERD"]) {
    assert.deepEqual(summary.advice.find((row) => row.key === key).horizons["15m"],
      { n: 1, meanPct: 5, good: 0, bad: 0, decided: 0, hitRate: null });
  }
});

test("stale quotes neither capture nor resolve, and old pending entries expire", () => {
  const stale = updateScoreboard(null, { advice, quotes: quotesAt(100, { stale: true }), selected: "SOL", now: T0 });
  assert.equal(stale.changed, false);
  assert.equal(stale.scoreboard.pending.length, 0);
  const captured = updateScoreboard(null, { advice: { buyAdvices: [{ advice: "KOOP", symbol: "SOL" }] }, quotes: quotesAt(100), selected: "SOL", now: T0 });
  const waiting = updateScoreboard(captured.scoreboard, { quotes: quotesAt(103, { stale: true }), now: T0 + HOUR + MIN });
  assert.equal(waiting.resolved, 0);
  assert.equal(waiting.scoreboard.pending.length, 1);
  assert.equal(waiting.scoreboard.pending[0].returns["15m"], undefined);
  const expired = updateScoreboard(waiting.scoreboard, { quotes: quotesAt(103, { stale: true }), now: T0 + 36 * HOUR + MIN });
  assert.equal(expired.changed, true);
  assert.equal(expired.scoreboard.pending.length, 0);
  const summary = summarizeScoreboard(expired.scoreboard);
  assert.equal(summary.recent.length, 0);
  assert.equal(summary.advice.find((row) => row.key === "KOOP").horizons["15m"], null);
});

test("a changed direction is captured at once and the same one again after four hours", () => {
  const buy = { buyAdvices: [{ advice: "KOOP", symbol: "SOL" }], sellAdvices: [] };
  const captured = updateScoreboard(null, { advice: buy, quotes: quotesAt(100), selected: "SOL", now: T0 });
  const earlier = updateScoreboard(captured.scoreboard, { advice: buy, quotes: quotesAt(100), selected: "SOL", now: T0 + 4 * HOUR - MIN });
  assert.equal(earlier.added, 0);
  const later = updateScoreboard(captured.scoreboard, { advice: buy, quotes: quotesAt(100), selected: "SOL", now: T0 + 4 * HOUR + MIN });
  assert.equal(later.added, 1);
  assert.equal(later.scoreboard.pending.length, 2);
  const teamUp = updateScoreboard(captured.scoreboard, { collaboration: { teams: [{ id: "markt", score: 70 }] }, quotes: quotesAt(100), selected: "SOL", now: T0 + 10 * MIN });
  const teamDown = updateScoreboard(teamUp.scoreboard, { collaboration: { teams: [{ id: "markt", score: 30 }] }, quotes: quotesAt(100), selected: "SOL", now: T0 + 11 * MIN });
  assert.equal(teamDown.added, 1, "a team direction change is a new observation");
  assert.ok(teamDown.scoreboard.pending.some((item) => item.group === "team" && item.direction === "down"));
});

test("normalisation drops malformed entries and keeps bounded recent history", () => {
  const dirty = normalizeScoreboard({
    updatedAt: "x",
    pending: [{ group: "advice", key: "KOOP", symbol: "sol", price: 2, at: T0, direction: "up", returns: { "1h": 1.5, "7d": 9 } },
      { group: "advice", key: "ONBEKEND", symbol: "SOL", price: 2, at: T0 }, { group: "team", key: "markt", symbol: "SOL", price: 0, at: T0 }],
    stats: { advice: { KOOP: { "1h": { n: 2, sumReturnPct: 3, good: 1, bad: 1 }, "7d": { n: 1 } }, "ONBEKEND": { "1h": { n: 1 } } }, team: { markt: { "24h": { n: 1, sumReturnPct: -1, good: 0, bad: 1 } } } },
    last: { "advice|KOOP|up|SOL": T0, onzin: "x" },
    recent: Array.from({ length: 20 }, (_, index) => ({ group: "advice", key: "KOOP", symbol: "SOL", direction: "up", at: T0 + index, returns: { "15m": 1 } }))
  });
  assert.equal(dirty.updatedAt, null);
  assert.equal(dirty.pending.length, 1);
  assert.deepEqual(dirty.pending[0], { group: "advice", key: "KOOP", symbol: "SOL", direction: "up", price: 2, at: T0, returns: { "1h": 1.5 } });
  assert.equal(dirty.recent.length, 12);
  assert.equal(dirty.recent.at(-1).at, T0 + 19);
  assert.deepEqual(dirty.last, { "advice|KOOP|up|SOL": T0 });
  assert.equal(dirty.stats.advice["ONBEKEND"], undefined);
  assert.equal(dirty.stats.advice.KOOP["7d"], undefined);
  assert.equal(normalizeScoreboard("kapot").pending.length, 0);
});
