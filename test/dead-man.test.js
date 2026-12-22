import test from "node:test";
import assert from "node:assert/strict";
import { deadManStatus, DEAD_MAN_IDLE_MS, DEAD_MAN_POSITION_MS } from "../lib/dead-man.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const planner = (ageMs) => ({ ageMs, lastAt: NOW - ageMs, verdict: ageMs > DEAD_MAN_IDLE_MS ? "stopped" : "healthy" });

test("a fresh planner with no open position is healthy", () => {
  const status = deadManStatus({ ledger: { cadence: { lastAt: NOW - 60000, ready: true } }, planner: planner(60000), now: NOW });
  assert.equal(status.ok, true);
  assert.equal(status.plannerStale, false);
  assert.equal(status.thresholdMs, DEAD_MAN_IDLE_MS);
  assert.equal(status.plannerAgeMs, 60000);
  assert.deepEqual(status.alerts, []);
});

test("a silent planner raises planner_stale; the threshold is stricter with an open position", () => {
  const idle = deadManStatus({ ledger: {}, planner: planner(DEAD_MAN_IDLE_MS + 1), now: NOW });
  assert.equal(idle.ok, false);
  assert.equal(idle.plannerStale, true);
  assert.equal(idle.alerts[0].code, "planner_stale");
  assert.match(idle.alerts[0].message, /wachten tot de planner terug is/);

  const open = deadManStatus({ ledger: { position: { symbol: "BTC", entry: 100, stop: 99 } }, planner: planner(3 * 60000), now: NOW });
  assert.equal(open.thresholdMs, DEAD_MAN_POSITION_MS);
  assert.equal(open.plannerStale, true);
  assert.equal(open.paperPositionOpen, true);
  assert.equal(open.ok, false);
  assert.match(open.alerts[0].message, /geen actieve stop/);

  const missing = deadManStatus({ ledger: {}, now: NOW });
  assert.equal(missing.plannerAgeMs, null);
  assert.equal(missing.plannerStale, true);
  assert.equal(missing.alerts[0].code, "planner_stale");
});

test("an open live or paper position without a valid stop raises live_position_unprotected", () => {
  const live = deadManStatus({ ledger: { tradingMode: "live", cadence: { lastAt: NOW }, live: { position: { symbol: "SOL", entry: 10, stop: 0 } } }, now: NOW });
  assert.equal(live.ok, false);
  assert.equal(live.mode, "live");
  assert.equal(live.livePositionOpen, true);
  assert.equal(live.livePositionWithoutStop, true);
  assert.ok(live.alerts.some(alert => alert.code === "live_position_unprotected"));
  assert.match(live.alerts.find(alert => alert.code === "live_position_unprotected").message, /SOL\/EUR/);

  const paper = deadManStatus({ ledger: { position: { symbol: "ETH", entry: 100 }, cadence: { lastAt: NOW } }, now: NOW });
  assert.equal(paper.ok, false);
  assert.equal(paper.livePositionWithoutStop, true);
  assert.ok(paper.alerts.some(alert => alert.code === "live_position_unprotected"));

  const safe = deadManStatus({ ledger: { position: { symbol: "ETH", entry: 100, stop: 99.5 }, cadence: { lastAt: NOW } }, now: NOW });
  assert.equal(safe.ok, true);
  assert.equal(safe.livePositionWithoutStop, false);
});
