import test from "node:test";
import assert from "node:assert/strict";
import { PAPER_BUDGET_RESERVE, paperBudgetStatus, paperReserveFor, scanBudgetDecision } from "../lib/budget-guard.js";
import { STORAGE_LIMITS } from "../lib/storage-budget.js";

const budget = (bytes, commands, now) => ({
  day: new Date(now).toISOString().slice(0, 10), lane: "paper", bytes, commands,
  limitBytes: STORAGE_LIMITS.paper.bytes, limitCommands: STORAGE_LIMITS.paper.commands
});

test("paper budget status warns at 80% and turns critical at 95%", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const ok = paperBudgetStatus(budget(1000000, 100, now), now);
  assert.equal(ok.level, "ok");
  assert.equal(ok.nearLimit, false);
  const warn = paperBudgetStatus(budget(181500000, 100, now), now);
  assert.equal(warn.level, "warn");
  assert.equal(warn.percent, 82.5);
  const critical = paperBudgetStatus(budget(1000, 13000, now), now);
  assert.equal(critical.level, "critical");
  assert.equal(critical.percentCommands, 96.3);
});

test("the reserve covers every remaining heartbeat and two emergency scans", () => {
  const now = Date.parse("2026-12-22T23:50:00Z");
  const reserve = paperReserveFor(now);
  assert.equal(reserve.minutesLeft, 10);
  assert.equal(reserve.bytes, 10 * PAPER_BUDGET_RESERVE.heartbeatBytesPerMinute + 2 * PAPER_BUDGET_RESERVE.emergencyScanBytes);
  assert.equal(reserve.commands, 10 * PAPER_BUDGET_RESERVE.heartbeatCommandsPerMinute + 2 * PAPER_BUDGET_RESERVE.emergencyScanCommands);
  const early = paperReserveFor(Date.parse("2026-12-22T00:01:00Z"));
  assert.ok(early.bytes > reserve.bytes && early.commands > reserve.commands);
});

test("a normal scan respects the reserve while an urgent minute trigger may use it", () => {
  const now = Date.parse("2026-12-22T23:50:00Z");
  const tight = budget(STORAGE_LIMITS.paper.bytes - 1000000, 12000, now);
  const normal = scanBudgetDecision({ budget: tight, now, urgent: false });
  assert.equal(normal.ok, false);
  assert.equal(normal.reason, "paper_budget_reserve");
  const urgent = scanBudgetDecision({ budget: tight, now, urgent: true });
  assert.equal(urgent.ok, true);
  const almostEmpty = scanBudgetDecision({ budget: budget(STORAGE_LIMITS.paper.bytes - 100000, 13490, now), now, urgent: true });
  assert.equal(almostEmpty.ok, false);
  assert.equal(almostEmpty.reason, "paper_budget_hard_limit");

  const morning = Date.parse("2026-12-22T01:00:00Z");
  const healthy = scanBudgetDecision({ budget: budget(10000000, 1000, morning), now: morning, urgent: false });
  assert.equal(healthy.ok, true);
  assert.equal(healthy.status.level, "ok");
  assert.equal(scanBudgetDecision({ budget: null, now }).ok, true);
});
