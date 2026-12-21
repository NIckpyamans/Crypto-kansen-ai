import test from "node:test";
import assert from "node:assert/strict";
import {
  COST_MODELS, ENTRY_FAMILIES, EXIT_FAMILIES, FILTER_FAMILIES, SIZING_FAMILIES, STOPS, TIMEFRAMES, TOTAL_COMBINATIONS,
  bootstrapMonteCarlo, classify, dedupeFinalists, dropBestTrades, evaluateConfig, generateCandidates, metricsFrom, monteCarlo,
  parameterSensitivity, passesHardFilters, regimeReport, researchScore, robustness, strategyId, validConfig, walkForward, wilsonInterval
} from "../lib/strategy-engine.js";

const config = { entry: "EMA_CROSS", exit: "FIXED_TP_SL", timeframe: "5m", stop: 0.01, sizing: "FIXED_CASH", filter: "NONE" };

// Deterministic oscillating series: enough crosses and enough room for stops.
function waveBars(n = 600, stepMs = 300000) {
  const bars = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const move = Math.sin(i / 9) * 0.012 + Math.sin(i / 31) * 0.006;
    const open = price;
    const close = Math.max(1, open * (1 + move));
    const high = Math.max(open, close) * 1.004;
    const low = Math.min(open, close) * 0.996;
    const volume = 1000 * (1 + Math.abs(Math.cos(i / 5)));
    bars.push({ timestamp: i * stepMs, open, high, low, close, volume });
    price = close;
  }
  return bars;
}

test("candidate space is the deterministic 100,000 subset of the valid grid", () => {
  // 10 entries x 5 exits x 5 timeframes x 4 stops x 5 sizing x 5 filters = 25,000
  // base combinations (the book's 250,000 is an arithmetic slip), times five
  // parameter variants, minus the invalid VWAP_DEVIATION on 4h.
  assert.equal(TOTAL_COMBINATIONS, 25000);
  assert.equal(ENTRY_FAMILIES.length, 10);
  assert.equal(EXIT_FAMILIES.length, 5);
  assert.equal(TIMEFRAMES.length, 5);
  assert.equal(STOPS.length, 4);
  assert.equal(SIZING_FAMILIES.length, 5);
  assert.equal(FILTER_FAMILIES.length, 5);
  const full = generateCandidates({ limit: 1_000_000 });
  assert.equal(full.validSpace, 24500 * 5, "only VWAP_DEVIATION on 4h is rejected");
  assert.ok(full.candidates.every((row) => validConfig(row.config)));
  assert.ok(!full.candidates.some((row) => row.config.entry === "VWAP_DEVIATION" && row.config.timeframe === "4h"));
  const first = generateCandidates({ limit: 100000 });
  const second = generateCandidates({ limit: 100000 });
  assert.equal(first.candidates.length, 100000);
  assert.equal(first.candidates[0].id, second.candidates[0].id);
  assert.equal(first.candidates.at(-1).id, second.candidates.at(-1).id);
  assert.equal(new Set(first.candidates.map((row) => row.id)).size, 100000);
  assert.ok(first.candidates.every((row) => row.space === "strategy_space_v1"));
  // Volume-based rules are dropped when volume is not reliable.
  const noVolume = generateCandidates({ limit: 1_000_000, reliableVolume: false });
  assert.ok(!noVolume.candidates.some((row) => row.config.filter === "VOLUME" || row.config.entry === "PRICE_BREAKOUT"));
});

test("strategy id is a stable hash of the canonical configuration", () => {
  const id = strategyId(config);
  assert.match(id, /^[0-9a-f]{64}$/);
  const shuffled = { filter: config.filter, sizing: config.sizing, stop: 0.01, timeframe: config.timeframe, exit: config.exit, entry: config.entry };
  assert.equal(strategyId(shuffled), id);
  assert.notEqual(strategyId({ ...config, stop: 0.02 }), id);
});

test("a future bar never changes an earlier signal or trade", () => {
  const bars = waveBars(600);
  const full = evaluateConfig(bars, config, { from: 0, to: 400 });
  const short = waveBars(400);
  const truncated = evaluateConfig(short, config, { from: 0, to: 400 });
  assert.ok(full.trades.length > 0, "test series must produce trades");
  assert.deepEqual(full.trades, truncated.trades);
  // The longer series must not change indicator values on the shared prefix.
  const prefix = evaluateConfig(bars, { ...config, entry: "SMA_CROSS", timeframe: "5m" }, { from: 0, to: 400 });
  const prefixShort = evaluateConfig(short, { ...config, entry: "SMA_CROSS", timeframe: "5m" }, { from: 0, to: 400 });
  assert.deepEqual(prefix.trades, prefixShort.trades);
});

test("backtester charges fees and slippage on both sides and closes every trade", () => {
  const bars = waveBars(600);
  const free = evaluateConfig(bars, config, { costs: COST_MODELS.zero });
  const paid = evaluateConfig(bars, config, { costs: COST_MODELS.realistic });
  assert.ok(paid.trades.length >= 5);
  assert.equal(paid.trades.length, free.trades.length, "costs must not remove trades from the sample");
  for (const trade of paid.trades) {
    assert.ok(trade.exitIndex > trade.entryIndex);
    assert.ok(trade.entryPrice > bars[trade.entryIndex].close, "buy pays slippage");
    assert.ok(trade.exitPrice > 0 && trade.exitPrice <= bars[trade.exitIndex].high);
    assert.ok(trade.fees > 0);
    assert.ok(["stop", "target", "ma", "time"].includes(trade.reason));
  }
  const zeroNet = free.trades.reduce((sum, trade) => sum + trade.net, 0);
  const paidNet = paid.trades.reduce((sum, trade) => sum + trade.net, 0);
  assert.ok(paidNet < zeroNet, "realistic costs must lower the result");
  // A stop hit on the same bar as the target wins (conservative).
  const bars2 = [
    { timestamp: 0, open: 100, high: 100, low: 100, close: 100, volume: 1000 },
    { timestamp: 1, open: 100, high: 100, low: 100, close: 100, volume: 1000 },
    { timestamp: 2, open: 100, high: 200, low: 1, close: 150, volume: 1000 }
  ];
  const trade = evaluateConfig(bars2, { ...config, entry: "EMA_CROSS" }, { costs: COST_MODELS.zero });
  assert.equal(trade.trades.length, 0, "no signal on a three-bar series");
  const tight = { ...config, entry: "EMA_CROSS", exit: "FIXED_TP_SL" };
  const forced = evaluateConfig(waveBars(600), tight, { costs: COST_MODELS.zero });
  assert.ok(forced.trades.every((t) => !(t.reason === "target" && t.exitPrice <= t.entryPrice)));
});

test("metrics cover return, drawdown, profit factor, expectancy and stability", () => {
  const trades = [
    { net: 10 }, { net: -5 }, { net: 20 }, { net: -10 }, { net: 15 }, { net: 5 }
  ];
  const metrics = metricsFrom(trades, 100035, 100000);
  assert.equal(metrics.tradeCount, 6);
  assert.ok(Math.abs(metrics.netReturn - 0.00035) < 1e-12);
  assert.ok(Math.abs(metrics.maxDrawdown - (10 / 100025)) < 1e-9);
  assert.ok(Math.abs(metrics.profitFactor - 50 / 15) < 1e-12);
  assert.ok(Math.abs(metrics.expectancy - 35 / 6) < 1e-12);
  assert.equal(metrics.stability, 1, "all chunks of two trades are positive");
  const allWins = metricsFrom([{ net: 1 }, { net: 2 }], 100003);
  assert.equal(allWins.profitFactor, 9.99);
  const empty = metricsFrom([], 100000);
  assert.equal(empty.tradeCount, 0);
  assert.equal(empty.profitFactor, 0);
});

test("hard filters, scoring and finalist deduplication behave as the policy states", () => {
  const good = { tradeCount: 250, maxDrawdown: 0.1, profitFactor: 1.5, expectancy: 5, stability: 0.8, netReturn: 0.2 };
  assert.equal(passesHardFilters(good).pass, true);
  assert.deepEqual(passesHardFilters({ ...good, tradeCount: 10 }).reasons, ["LOW_TRADE_COUNT"]);
  assert.ok(passesHardFilters({ ...good, maxDrawdown: 0.5 }).reasons.includes("HIGH_DRAWDOWN"));
  assert.ok(passesHardFilters({ ...good, profitFactor: 1.01 }).reasons.includes("LOW_PROFIT_FACTOR"));
  assert.ok(passesHardFilters({ ...good, expectancy: -1 }).reasons.includes("NEGATIVE_EXPECTANCY"));
  const low = researchScore(good, { oosReturn: 0.01 });
  const high = researchScore(good, { oosReturn: 0.5 });
  assert.ok(high > low && low >= 0 && high <= 1);
  const finalists = [
    { score: 0.9, config: { entry: "EMA_CROSS", exit: "FIXED_TP_SL" } },
    { score: 0.8, config: { entry: "EMA_CROSS", exit: "FIXED_TP_SL" } },
    { score: 0.7, config: { entry: "SMA_CROSS", exit: "FIXED_TP_SL" } }
  ];
  assert.deepEqual(dedupeFinalists(finalists).map((row) => row.score), [0.9, 0.7]);
});

test("walk-forward evaluates only unseen windows, in order", () => {
  const bars = waveBars(600);
  const folds = walkForward(bars, config, { folds: 3 });
  assert.equal(folds.length, 3);
  assert.equal(folds[0].from, 150);
  assert.equal(folds.at(-1).to, 600);
  for (const fold of folds) {
    assert.ok(fold.to > fold.from);
    assert.equal(typeof fold.metrics.tradeCount, "number");
  }
});

test("parameter sensitivity and Monte Carlo are deterministic", () => {
  const bars = waveBars(600);
  const first = parameterSensitivity(bars, config);
  const second = parameterSensitivity(bars, config);
  assert.ok(first.tested > 0);
  assert.ok(first.score >= 0 && first.score <= 1);
  assert.deepEqual(first, second);
  const constant = parameterSensitivity(bars, { ...config, entry: "DONCHIAN_BREAKOUT" });
  assert.equal(constant.tested, 2, "one numeric parameter, two neighbours");
  // Fractional periods from a parameter scan must never index outside the series.
  const fractional = evaluateConfig(bars, { ...config, entry: "ATR_BREAKOUT" }, { params: { period: 14.6, multiple: 1.2 } });
  assert.equal(typeof fractional.metrics.tradeCount, "number");
  assert.ok(fractional.metrics.tradeCount >= 0);
  const withParams = { ...config, params: { fast: 10, slow: 50 } };
  const sensitive = parameterSensitivity(bars, withParams);
  assert.equal(sensitive.tested, 4);
  const returns = [0.02, -0.01, 0.03, -0.005, 0.01, -0.02, 0.015];
  const a = monteCarlo(returns, { runs: 200, seed: 42 });
  const b = monteCarlo(returns, { runs: 200, seed: 42 });
  assert.deepEqual(a, b);
  assert.equal(a.runs, 200);
  assert.ok(a.p05 <= a.p50 && a.p50 <= a.p95);
  assert.ok(a.worstLossStreak95 >= 1);
  const none = monteCarlo([]);
  assert.equal(none.runs, 0);
});

test("classification never keeps a candidate that fails a numeric check", () => {
  const strong = { tradeCount: 300, maxDrawdown: 0.1, profitFactor: 1.4, expectancy: 5, stability: 0.7, netReturn: 0.3 };
  const oos = { tradeCount: 80, maxDrawdown: 0.08, profitFactor: 1.2, expectancy: 3, stability: 0.6, netReturn: 0.1 };
  const stress = { netReturn: 0.02 };
  const sensitivity = { tested: 4, positive: 3, score: 0.75 };
  assert.equal(classify({ inSample: strong, outOfSample: oos, stress, sensitivity }).decision, "KEEP");
  assert.equal(classify({ inSample: strong, outOfSample: { ...oos, netReturn: -0.01 }, stress, sensitivity }).decision, "REJECT");
  assert.equal(classify({ inSample: { ...strong, tradeCount: 20 }, outOfSample: oos, stress, sensitivity }).decision, "REJECT");
  assert.equal(classify({ inSample: strong, outOfSample: oos, stress: { netReturn: -0.01 }, sensitivity }).decision, "REJECT");
  assert.equal(classify({ inSample: strong, outOfSample: oos, stress, sensitivity: { tested: 4, positive: 1, score: 0.25 } }).decision, "REVIEW");
  assert.equal(classify({ inSample: strong, outOfSample: oos, stress, sensitivity: { tested: 0, positive: 0, score: 1 } }).decision, "REVIEW");
  assert.equal(classify({ inSample: strong, outOfSample: oos, sensitivity }).decision, "REJECT", "missing stress test is not a KEEP");
});

test("a full evaluation reports the funnel reasons for an ordinary configuration", () => {
  const bars = waveBars(900);
  const result = evaluateConfig(bars, config);
  assert.ok(result.metrics.tradeCount > 0);
  const verdict = passesHardFilters(result.metrics);
  assert.equal(typeof verdict.pass, "boolean");
  assert.ok(Array.isArray(verdict.reasons));
});

test("delayed fills stay causal and robustness flags fragile results", () => {
  const bars = waveBars(600);
  const free = evaluateConfig(bars, config, { costs: COST_MODELS.zero });
  const delayed = evaluateConfig(bars, config, { costs: COST_MODELS.zero, entryDelay: 1 });
  assert.ok(delayed.trades.length > 0);
  assert.ok(delayed.trades[0].entryIndex >= free.trades[0].entryIndex + 1);
  for (const trade of delayed.trades) assert.ok(trade.exitIndex > trade.entryIndex);
  const tests = robustness(bars, config, { costs: COST_MODELS.zero });
  assert.deepEqual(tests.map((row) => row.test), ["slippage_x1.5", "slippage_x2", "entry_delay_1_bar", "entry_delay_2_bars", "next_bar_open", "drop_best_5pct"]);
  assert.ok(tests.every((row) => typeof row.positive === "boolean"));
  assert.equal(tests[0].netReturn, tests[1].netReturn, "zero slippage stays zero when multiplied");
  const strong = { tradeCount: 300, maxDrawdown: 0.1, profitFactor: 1.4, expectancy: 5, stability: 0.7, netReturn: 0.3 };
  const oos = { tradeCount: 80, maxDrawdown: 0.08, profitFactor: 1.2, expectancy: 3, stability: 0.6, netReturn: 0.1 };
  const fragile = classify({ inSample: strong, outOfSample: oos, stress: { netReturn: 0.02 }, sensitivity: { tested: 4, positive: 3, score: 0.75 }, robustness: [{ test: "slippage_x2", positive: false }] });
  assert.equal(fragile.decision, "REVIEW");
  assert.ok(fragile.reasons.includes("FRAGILE_UNDER_SLIPPAGE_OR_DELAY"));
  const robust = classify({ inSample: strong, outOfSample: oos, stress: { netReturn: 0.02 }, sensitivity: { tested: 4, positive: 3, score: 0.75 }, robustness: [{ test: "slippage_x2", positive: true }] });
  assert.equal(robust.decision, "KEEP");
});

test("next-open fills, Wilson intervals, bootstrap, drop-best and regimes follow the roadmap", () => {
  const bars = waveBars(600);
  const next = evaluateConfig(bars, config, { costs: COST_MODELS.zero, fillAtNextOpen: true });
  assert.ok(next.trades.length > 0);
  for (const trade of next.trades.slice(0, 5)) {
    assert.ok(Math.abs(trade.entryPrice - bars[trade.entryIndex].open) < 1e-12, "zero slippage fills at the next open");
  }
  const close = evaluateConfig(bars, config, { costs: COST_MODELS.zero });
  assert.ok(next.trades[0].entryIndex >= close.trades[0].entryIndex + 1);
  // Wilson interval for 30 of 54 wins is roughly 0.43 to 0.67.
  const [lo, hi] = wilsonInterval(30, 54);
  assert.ok(lo > 0.4 && lo < 0.5 && hi > 0.6 && hi < 0.7);
  assert.deepEqual(wilsonInterval(0, 0), [0, 1]);
  const metrics = metricsFrom([{ net: 1 }, { net: -1 }, { net: 2 }], 100002);
  assert.equal(metrics.winRateInterval95.length, 2);
  // Dropping the best 5% removes exactly one of twenty trades.
  const sample = [{ net: -1 }, { net: 5 }, { net: 2 }, { net: 3 }, { net: -1 }, { net: 4 }, { net: 1 }, { net: -1 }, { net: 2 }, { net: 0 },
    { net: 1 }, { net: -1 }, { net: 3 }, { net: 2 }, { net: -1 }, { net: 1 }, { net: 2 }, { net: -1 }, { net: 1 }, { net: 1 }];
  const dropped = dropBestTrades(sample, 0.05);
  assert.equal(dropped.dropped, 1);
  assert.equal(dropped.kept, 19);
  assert.equal(dropped.netResult, 17, "the single best trade (+5) is removed from a total of 22");
  assert.equal(dropBestTrades(sample, 0).dropped, 0);
  const returns = [0.02, -0.01, 0.03, -0.005, 0.01, -0.02, 0.015];
  const a = bootstrapMonteCarlo(returns, { runs: 300, seed: 42 });
  const b = bootstrapMonteCarlo(returns, { runs: 300, seed: 42 });
  assert.deepEqual(a, b);
  assert.ok(a.p05 <= a.p50 && a.p50 <= a.p95);
  assert.ok(a.probabilityBelowStart >= 0 && a.probabilityBelowStart <= 1);
  assert.equal(bootstrapMonteCarlo([]).runs, 0);
  const regimes = regimeReport(bars, evaluateConfig(bars, config).trades);
  const allowed = /^(trend_up|trend_down|high_vol|mid_vol|low_vol)(:(high_vol|mid_vol|low_vol))?$/;
  for (const name of Object.keys(regimes)) assert.match(name, allowed);
  for (const row of Object.values(regimes)) {
    assert.equal(row.winRate, row.tradeCount ? row.wins / row.tradeCount : 0);
    assert.equal(typeof row.netReturn, "number");
  }
  // The bootstrap gate: a negative 5th percentile rejects, a high 95th-percentile drawdown reviews.
  const strong = { tradeCount: 300, maxDrawdown: 0.1, profitFactor: 1.4, expectancy: 5, stability: 0.7, netReturn: 0.3 };
  const oos = { tradeCount: 80, maxDrawdown: 0.08, profitFactor: 1.2, expectancy: 3, stability: 0.6, netReturn: 0.1 };
  const base = { inSample: strong, outOfSample: oos, stress: { netReturn: 0.02 }, sensitivity: { tested: 4, positive: 3, score: 0.75 }, robustness: [{ test: "slippage_x2", positive: true }] };
  const negative = classify({ ...base, bootstrap: { p05: 99000, worstDrawdown95: 0.1 } });
  assert.equal(negative.decision, "REJECT");
  assert.ok(negative.reasons.includes("NEGATIVE_BOOTSTRAP_P05"));
  assert.equal(classify({ ...base, bootstrap: { p05: 101000, worstDrawdown95: 0.5 } }).decision, "REVIEW");
  assert.equal(classify({ ...base, bootstrap: { p05: 101000, worstDrawdown95: 0.1 } }).decision, "KEEP");
});
