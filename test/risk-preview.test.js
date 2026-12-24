import test from "node:test";
import assert from "node:assert/strict";
import { liveCaps } from "../lib/live.js";
import { budgetState, riskPreview, liveDayKey, liveWeekKey, trailingLossCount, weeklyLossLimitEur, totalLossLimitEur } from "../lib/risk-preview.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const book = () => ({ day: { day: liveDayKey(NOW), baseEur: 50 }, week: { week: liveWeekKey(NOW), baseEur: 50 }, total: { baseEur: 50 }, trades: [] });
const plan = (stop = 99.1) => ({ cash: 0, position: { allocation: 50, entry: 100, stop, target: 105 } });

test("the default safe limits cap the order at 25 euro and 50% of the free balance", () => {
  const preview = riskPreview({ state: { ...plan(99.1), live: book() }, caps: liveCaps({}), now: NOW, eurAvailable: 50 });
  assert.equal(preview.ok, true);
  assert.equal(preview.orderEur, 25);
  assert.equal(preview.feeEur, 0.06);
  assert.ok(preview.stopLossEur > 0 && preview.stopLossEur < 1);
  assert.ok(preview.stopLossPctVanSaldo > 0 && preview.stopLossPctVanSaldo < 2);
  assert.equal(preview.inzetPctVanSaldo, 50);
  assert.equal(preview.limits.riskPerTradeEur, 1);
  assert.equal(preview.limits.exposureEur, 25);
  assert.deepEqual(preview.remaining, { dailyEur: 5, weeklyEur: 10, totalEur: 15 });
  assert.ok(preview.warnings.some(item => item.code === "large_order_warning"));
  assert.equal(preview.blockers.some(item => item.code === "risk_per_trade_exceeded"), false);
});

test("a wide stop, a strict own risk cap and a lower total exposure cap block the order", () => {
  const wide = riskPreview({ state: { ...plan(85), live: book() }, caps: liveCaps({}), now: NOW, eurAvailable: 50 });
  assert.equal(wide.ok, false);
  assert.ok(wide.blockers.some(item => item.code === "risk_per_trade_exceeded"));
  assert.ok(wide.stopLossEur > 0.5);

  const strict = riskPreview({ state: { ...plan(99.1), live: book() }, caps: liveCaps({ LIVE_MAX_RISK_EUR: "0.3" }), now: NOW, eurAvailable: 50 });
  assert.ok(strict.blockers.some(item => item.code === "risk_per_trade_exceeded"));

  const capped = riskPreview({ state: { ...plan(99.1), live: book() }, caps: liveCaps({ LIVE_MAX_EXPOSURE_PCT: "50", LIVE_MAX_ORDER_EUR: "100" }), now: NOW, eurAvailable: 50, orderEur: 30 });
  assert.ok(capped.blockers.some(item => item.code === "exposure_exceeded"));
  assert.equal(capped.limits.exposureEur, 25);
});

test("daily, weekly and total losses come from closed live trades and set the matching blocker", () => {
  const trades = [
    { pnlEur: -3, at: NOW - 3600000, day: liveDayKey(NOW - 3600000) },
    { pnlEur: -4, at: NOW - 86400000, day: liveDayKey(NOW - 86400000) }
  ];
  const base = { ...book(), trades };
  const budget = budgetState({ book: base, caps: liveCaps({}), now: NOW });
  assert.equal(budget.day.pnlEur, -3);
  assert.equal(budget.week.pnlEur, -7);
  assert.equal(budget.total.pnlEur, -7);
  assert.equal(budget.day.remainingEur, 2);
  assert.equal(budget.week.remainingEur, 3);
  assert.equal(budget.total.remainingEur, 8);
  assert.equal(budget.day.hit, false);
  assert.equal(budget.week.hit, false);

  const withToday = { ...base, trades: [...trades, { pnlEur: -2.5, at: NOW - 60000, day: liveDayKey(NOW) }] };
  const dayHit = riskPreview({ state: { ...plan(99.1), live: withToday }, caps: liveCaps({}), now: NOW, eurAvailable: 50 });
  assert.ok(dayHit.blockers.some(item => item.code === "daily_loss_cap"));
  assert.equal(dayHit.remaining.dailyEur, 0);

  const weekHit = riskPreview({ state: { ...plan(99.1), live: base }, caps: liveCaps({ LIVE_WEEKLY_LOSS_PCT: "10" }), now: NOW, eurAvailable: 50 });
  assert.ok(weekHit.blockers.some(item => item.code === "weekly_loss_cap"));
  const totalHit = riskPreview({ state: { ...plan(99.1), live: base }, caps: liveCaps({ LIVE_TOTAL_LOSS_PCT: "10" }), now: NOW, eurAvailable: 50 });
  assert.ok(totalHit.blockers.some(item => item.code === "total_loss_cap"));
  assert.equal(weeklyLossLimitEur(base, liveCaps({})), 10);
  assert.equal(totalLossLimitEur(base, liveCaps({})), 15);
});

test("a recovery pause blocks, a missing stop is estimated with a warning and an invalid stop blocks", () => {
  const pausedBook = { ...book(), pauseUntil: NOW + 3600000 };
  const paused = riskPreview({ state: { ...plan(99.1), live: pausedBook }, caps: liveCaps({}), now: NOW, eurAvailable: 50 });
  assert.ok(paused.blockers.some(item => item.code === "recovery_pause"));
  assert.equal(paused.budget.paused, true);

  const estimated = riskPreview({ state: { live: book() }, caps: liveCaps({}), now: NOW, eurAvailable: 50, orderEur: 10, entry: 100 });
  assert.equal(estimated.stopEstimated, true);
  assert.equal(estimated.stop, 99.1);
  assert.ok(estimated.warnings.some(item => item.code === "stop_estimated"));
  assert.ok(estimated.stopLossEur > 0);

  const invalid = riskPreview({ state: { ...plan(101), live: book() }, caps: liveCaps({}), now: NOW, eurAvailable: 50 });
  assert.ok(invalid.blockers.some(item => item.code === "stop_invalid"));

  const unknown = riskPreview({ state: { live: book() }, caps: liveCaps({}), now: NOW });
  assert.equal(unknown.orderEur, null);
  assert.ok(unknown.warnings.some(item => item.code === "order_unknown"));

  assert.equal(trailingLossCount([{ pnlEur: 1 }, { pnlEur: -1 }, { pnlEur: -2 }, { pnlEur: -0.5 }]), 3);
  assert.equal(trailingLossCount([{ pnlEur: -1 }, { pnlEur: 2 }]), 0);
});
