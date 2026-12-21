import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_GOVERNOR, evaluateRules, governorFromEnv, ledgerGovernor, positionSizeForRisk } from "../lib/risk-rules.js";

const rules = { initial: 100000, profitTarget: 0.10, maxDailyLoss: 0.05, maxTotalLoss: 0.10, minTradingDays: 4, maxDays: 30 };

test("rule checker follows every bar, so a profitable bot can still fail on one bad day", () => {
  // Ends +12% overall, but day 2 dips 6.5% below that day's starting equity.
  const equity = [100000, 108000, 108000, 101000, 112000];
  const days = [1, 1, 2, 2, 3];
  assert.deepEqual(evaluateRules(equity, days, rules), { status: "FAIL", reason: "daily_loss", day: 2 });
  // Same path without the dip passes on day 3 after the minimum trading days.
  const calm = evaluateRules([100000, 108000, 104000, 112000, 112000], [1, 1, 2, 3, 4], rules);
  assert.equal(calm.status, "PASS");
  assert.equal(calm.reason, "profit_target");
  // A total loss breach is reported on the bar where it happens.
  assert.deepEqual(evaluateRules([100000, 89000], [1, 2], rules), { status: "FAIL", reason: "total_loss", day: 2 });
  // Slow and steady: never reaches the target within the time limit.
  assert.equal(evaluateRules([100000, 101000], [1, 2], { ...rules, maxDays: 1 }).status, "TIMEOUT");
  assert.throws(() => evaluateRules([100000], [], rules), /invalid_rules_input/);
  assert.throws(() => evaluateRules([0], [1], { initial: 0 }), /invalid_rules_input/);
});

test("position size comes from the stop distance and never exceeds the cash", () => {
  // 1% risk on 5 EUR with a 2% stop distance.
  const sized = positionSizeForRisk({ equity: 5, riskPct: 0.01, entry: 100, stop: 98 });
  assert.ok(Math.abs(sized.amount - 2.5) < 1e-12);
  assert.ok(Math.abs(sized.risk - 0.05) < 1e-12);
  // A very tight stop would exceed the cash: the size is capped at equity.
  const capped = positionSizeForRisk({ equity: 5, riskPct: 0.5, entry: 100, stop: 99.99 });
  assert.ok(capped.amount <= 5 + 1e-9);
  // Minimum lot rounding goes down; below the minimum the trade is skipped.
  assert.equal(positionSizeForRisk({ equity: 5, riskPct: 0.01, entry: 100, stop: 98, minimum: 1 }), null);
  assert.equal(positionSizeForRisk({ equity: 5, riskPct: 0.01, entry: 100, stop: 100 }), null);
  assert.equal(positionSizeForRisk({ equity: 0, riskPct: 0.01, entry: 100, stop: 98 }), null);
});

test("governor reads the paper ledger and stops before the external limit", () => {
  const base = { initialCash: 5, realized: 0, position: null, events: [] };
  const now = Date.UTC(2026, 11, 21, 12, 0, 0);
  const open = ledgerGovernor(base, DEFAULT_GOVERNOR, now);
  assert.equal(open.allowed, true);
  assert.equal(open.reason, null);
  assert.equal(open.openPositions, 0);
  // 2% daily stop on 5 EUR = 0.10 EUR; a 0.12 loss today blocks.
  const daily = ledgerGovernor({ ...base, realized: -0.12, events: [{ type: "closed", at: now - 60000, net: -0.12 }] }, DEFAULT_GOVERNOR, now);
  assert.equal(daily.allowed, false);
  assert.equal(daily.reason, "daily_loss_limit");
  // Yesterday's loss only counts toward the total stop (7% = 0.35 EUR).
  const yesterday = ledgerGovernor({ ...base, realized: -0.20, events: [{ type: "closed", at: now - 86400000, net: -0.20 }] }, DEFAULT_GOVERNOR, now);
  assert.equal(yesterday.allowed, true);
  assert.ok(Math.abs(yesterday.totalLoss - 0.04) < 1e-12);
  const total = ledgerGovernor({ ...base, realized: -0.40, events: [{ type: "closed", at: now - 86400000, net: -0.40 }] }, DEFAULT_GOVERNOR, now);
  assert.equal(total.allowed, false);
  assert.equal(total.reason, "total_loss_limit");
  // One open position already fills the default maximum of one.
  const busy = ledgerGovernor({ ...base, position: { symbol: "BTC" } }, DEFAULT_GOVERNOR, now);
  assert.equal(busy.allowed, false);
  assert.equal(busy.reason, "max_positions");
  // Environment overrides are read safely.
  assert.deepEqual(governorFromEnv({ RISK_DAILY_STOP_PCT: "0.01", RISK_TOTAL_STOP_PCT: "0.05", RISK_MAX_POSITIONS: "2" }), { maxDailyLoss: 0.01, maxTotalLoss: 0.05, maxPositions: 2 });
  assert.deepEqual(governorFromEnv({ RISK_DAILY_STOP_PCT: "nope", RISK_MAX_POSITIONS: "0" }), DEFAULT_GOVERNOR);
});
