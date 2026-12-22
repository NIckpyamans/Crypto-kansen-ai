import test from "node:test";
import assert from "node:assert/strict";
import { parseBookLevels, simulateMarketFill, simulateLimitFill, simulatePolicyComparison } from "../lib/paper-fill-model.js";
import { chooseExecution, updateExecutionPolicyTrial, summarizeExecutionPolicyTrial } from "../lib/execution-chooser.js";

const approx = (actual, expected, epsilon = 1e-4) => {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} should be within ${epsilon} of ${expected}`);
};

const book = {
  bids: [[99.9, 2], [99.8, 5], [99.5, 20]],
  asks: [[100.1, 1], [100.2, 2], [100.5, 30]]
};
const quote = { bid: 99.9, ask: 100.1, mid: 100 };

test("a market buy walks asks, includes the fee in the euro budget and reports partial fills", () => {
  const levels = parseBookLevels(book);
  assert.equal(levels.bids[0].price, 99.9);
  assert.equal(levels.asks[0].price, 100.1);
  assert.equal(levels.asks[2].value, 30 * 100.5);
  const full = simulateMarketFill({ side: "buy", amountQuote: 50, book, feeRate: 0.0025, referencePrice: 100 });
  assert.equal(full.available, true);
  assert.equal(full.filled, true);
  assert.equal(full.partial, false);
  assert.equal(full.side, "buy");
  assert.equal(full.levelsConsumed, 1);
  assert.equal(full.averagePrice, 100.1);
  const quoteBudget = 50 / 1.0025;
  approx(full.filledQuote, quoteBudget, 1e-5);
  approx(full.feeEur, quoteBudget * 0.0025, 1e-5);
  approx(full.totalCostEur, 50, 1e-5);
  approx(full.slippagePct, 0.1, 0.001);

  const partial = simulateMarketFill({ side: "buy", amountQuote: 1e6, book, feeRate: 0.0025, referencePrice: 100 });
  assert.equal(partial.filled, true);
  assert.equal(partial.partial, true);
  assert.equal(partial.reason, "insufficient_depth");
  assert.equal(partial.levelsConsumed, 3);
  assert.ok(partial.remainingQuote > 0);
  assert.ok(partial.averagePrice > 100.1);
});

test("a market sell walks bids and a missing book degrades safely", () => {
  const sell = simulateMarketFill({ side: "sell", amount: 6, book, feeRate: 0.0025, referencePrice: 100 });
  assert.equal(sell.filled, true);
  assert.equal(sell.partial, false);
  // 2 @ 99.9 and 4 @ 99.8 => avg 99.8333
  approx(sell.averagePrice, (2 * 99.9 + 4 * 99.8) / 6, 1e-4);
  assert.ok(sell.slippagePct > 0);
  approx(sell.totalCostEur, sell.filledQuote - sell.feeEur, 1e-5);
  const partial = simulateMarketFill({ side: "sell", amount: 100, book });
  assert.equal(partial.partial, true);
  assert.equal(partial.remainingAmount, 73);
  const missing = simulateMarketFill({ side: "buy", amountQuote: 10, book: null });
  assert.equal(missing.available, false);
  assert.equal(missing.filled, false);
  assert.equal(missing.reason, "book_unavailable");
});

test("a limit buy fills immediately when it crosses the ask and uses a queue model when resting", () => {
  const crossing = simulateLimitFill({ side: "buy", price: 100.1, amountQuote: 50, book, feeRate: 0.0015, referencePrice: 100 });
  assert.equal(crossing.immediate, true);
  assert.equal(crossing.fillProbabilityPct, 100);
  assert.equal(crossing.expectedAveragePrice, 100.1);
  assert.equal(crossing.levelsConsumed, 1);
  approx(crossing.feeEur, crossing.expectedFillQuote * 0.0015, 1e-6);
  approx(crossing.totalCostEur, crossing.expectedFillQuote * 1.0015, 1e-4);

  const resting = simulateLimitFill({ side: "buy", price: 99.8, amountQuote: 50, book, queueAheadPct: 0.5, volatilityPct: 1, ttlMinutes: 30, referencePrice: 100 });
  assert.equal(resting.available, true);
  assert.equal(resting.immediate, false);
  assert.equal(resting.reason, "resting_limit");
  assert.ok(resting.fillProbabilityPct > 5 && resting.fillProbabilityPct < 95);
  assert.ok(resting.expectedFillFraction > 0 && resting.expectedFillFraction < 0.5);
  assert.ok(resting.expectedFillQuote > 0 && resting.expectedFillQuote < 50 / 1.0015);
  assert.equal(resting.expectedAveragePrice, 99.8);
  assert.ok(resting.savingsVsMarket === null);
  const far = simulateLimitFill({ side: "buy", price: 90, amountQuote: 50, book, queueAheadPct: 0.9, volatilityPct: 0.1 });
  assert.ok(far.fillProbabilityPct < resting.fillProbabilityPct);
});

test("policy comparison returns both market and limit simulations", () => {
  const result = simulatePolicyComparison({ side: "buy", amountQuote: 50, book, quote, feeRateTaker: 0.0025, feeRateMaker: 0.0015, limitPrice: 99.9, volatilityPct: 1 });
  assert.equal(result.side, "buy");
  assert.equal(result.market.filled, true);
  assert.equal(result.limit.available, true);
  assert.equal(result.limitPrice, 99.9);
  assert.ok(result.limit.expectedFillAmount > 0);
});

test("execution chooser keeps sells and wide spreads on market orders", () => {
  const sell = chooseExecution({ side: "sell", amountQuote: 50, book, quote, env: {} });
  assert.equal(sell.policy, "market");
  assert.match(sell.reason, /Verkoop/);
  const wideBook = { bids: [[98, 10]], asks: [[101, 10]] };
  const wide = chooseExecution({ side: "buy", amountQuote: 20, book: wideBook, quote: { bid: 98, ask: 101, mid: 99.5 }, env: {} });
  assert.equal(wide.policy, "market");
  assert.match(wide.reason, /Spread/);
  const urgent = chooseExecution({ side: "buy", amountQuote: 20, book, quote, urgency: "high", env: {} });
  assert.equal(urgent.policy, "market");
  const missing = chooseExecution({ side: "buy", amountQuote: 20, book: null, quote, env: {} });
  assert.equal(missing.policy, "market");
});

test("execution chooser picks a maker limit when the expected saving is high enough", () => {
  const plan = chooseExecution({ side: "buy", amountQuote: 50, book, quote, volatilityPct: 1.5, env: {} });
  assert.equal(plan.policy, "limit_maker");
  assert.equal(plan.limitPrice, 99.9);
  assert.equal(plan.ttlMs, 30 * 60000);
  assert.ok(plan.checks.expectedSavingPct > plan.checks.limitBenefitPct);
  assert.ok(plan.checks.limitProbabilityPct >= 35);
  assert.equal(plan.slices.length, 1);
  assert.equal(plan.slices[0].type, "limit");
});

test("execution chooser splits a large or partial market order", () => {
  const thin = { bids: [[99.9, 1]], asks: [[100.1, 0.05], [100.2, 0.1]] };
  const plan = chooseExecution({ side: "buy", amountQuote: 100, book: thin, quote, volatilityPct: 0.05, env: {} });
  assert.equal(plan.policy, "split_market");
  assert.ok(plan.slices.length >= 2);
  approx(plan.slices.reduce((total, slice) => total + slice.amountQuote, 0), 100, 0.011);
  assert.ok(plan.slices.every((slice) => slice.type === "market"));
  const huge = chooseExecution({ side: "buy", amountQuote: 5000, book, quote, volatilityPct: 2, env: {} });
  assert.equal(huge.policy, "split_market");
  assert.equal(huge.slices.length, 3);
});

test("execution trial records a paper pending entry, resolves it as filled and summarizes the result", () => {
  const publishedAt = 1_000_000;
  const pendingPortfolio = { pending: { symbol: "SOL", publishedAt, allocation: 50, entry: 100.3, entryLow: 100, stop: 99.1, target: 105 }, position: null };
  const first = updateExecutionPolicyTrial(null, { portfolio: pendingPortfolio, quote, orderBook: book, now: 1_001_000, env: {}, volatilityPct: 1.5 });
  assert.equal(first.changed, true);
  assert.equal(first.trial.pending.symbol, "SOL");
  assert.equal(first.trial.pending.id, `SOL|${publishedAt}`);
  assert.equal(first.trial.pending.policy, "limit_maker");
  const again = updateExecutionPolicyTrial(first.trial, { portfolio: pendingPortfolio, quote, orderBook: book, now: 1_002_000, env: {}, volatilityPct: 1.5 });
  assert.equal(again.changed, false);
  assert.equal(again.trial.items.length, 0);
  const opened = { pending: null, position: { symbol: "SOL", openedAt: 1_005_000, entry: 100.3 } };
  const resolved = updateExecutionPolicyTrial(again.trial, { portfolio: opened, quote, orderBook: book, now: 1_005_000, env: {}, volatilityPct: 1.5 });
  assert.equal(resolved.changed, true);
  assert.equal(resolved.trial.pending, null);
  assert.equal(resolved.trial.items.length, 1);
  assert.equal(resolved.trial.items[0].outcome, "filled");
  assert.ok(resolved.trial.items[0].estimatedSavingEur > 0);
  assert.ok(resolved.trial.items[0].savingPct > 0);
  const summary = summarizeExecutionPolicyTrial(resolved.trial, { now: 1_006_000 });
  assert.equal(summary.stats.trials, 1);
  assert.equal(summary.stats.filled, 1);
  assert.equal(summary.stats.byPolicy.limit_maker, 1);
  assert.equal(summary.stats.limitFillRatePct, 100);
  assert.match(summary.decisionNote, /1\/10/);
  assert.equal(summary.currentPlan, null);
});

test("execution trial resolves expiry when the paper pending disappears and keeps valid items bounded", () => {
  const pendingPortfolio = { pending: { symbol: "BTC", publishedAt: 5000, allocation: 25, entry: 100.3, entryLow: 100, stop: 99.1, target: 105 }, position: null };
  const started = updateExecutionPolicyTrial(null, { portfolio: pendingPortfolio, quote, orderBook: null, now: 6000, env: {} });
  assert.equal(started.trial.pending.policy, "market");
  const gone = updateExecutionPolicyTrial(started.trial, { portfolio: { pending: null, position: null }, quote, orderBook: null, now: 7000, env: {} });
  assert.equal(gone.trial.items[0].outcome, "expired_or_changed");
  assert.equal(gone.trial.items[0].policy, "market");
  const many = updateExecutionPolicyTrial({ items: Array.from({ length: 100 }, (_, i) => ({ ...gone.trial.items[0], id: `BTC|${i}`, publishedAt: i, outcome: "filled" })) },
    { portfolio: { pending: null, position: null }, now: 8000 });
  assert.equal(many.trial.items.length, 80);
  const summary = summarizeExecutionPolicyTrial(many.trial, { now: 9000 });
  assert.equal(summary.items.length, 10);
});
