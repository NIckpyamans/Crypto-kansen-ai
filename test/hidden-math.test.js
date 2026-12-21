import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adjustmentCoefficient, annualSharpe, bootstrapMeanCI, breakevenRewardRisk, breakevenWinRate, cushionForRuin, dsr,
  expectedMaxSharpe, luckThreshold, normalCdf, normalInv, psr, rAudit, ruinProbability, sharpeSe, signFlipPValue, sortino, tStat, tradesNeeded,
  yearsToSignificance
} from "../lib/hidden-math.js";
import { emptyJournal, journalFingerprint, loadHoldout, loadJournal, luckBarFor, recordExperiment, saveHoldout } from "../lib/experiments.js";
import {
  COST_MODELS, POLICY, POLICY_HASH, START_EQUITY, buyAndHoldReturn, classify, evaluateConfig, fragility, lookaheadNudge, robustness
} from "../lib/strategy-engine.js";

function waveBars(count) {
  const bars = []; let price = 100;
  for (let i = 0; i < count; i++) {
    const move = Math.sin(i / 9) * 0.012 + Math.sin(i / 31) * 0.006;
    const open = price, close = Math.max(1, open * (1 + move));
    bars.push({ timestamp: i * 300000, open, high: Math.max(open, close) * 1.004, low: Math.min(open, close) * 0.996, close, volume: 1000 });
    price = close;
  }
  return bars;
}

test("break-even, expectancy and required trades follow the hidden math examples", () => {
  assert.equal(breakevenWinRate(3), 0.25);
  assert.ok(Math.abs(breakevenWinRate(3, 0.3) - 0.325) < 1e-9, "0.3R cost lifts 25% to 32.5%");
  assert.equal(breakevenWinRate(0.182), 1 / (1 + 0.182));
  assert.ok(Math.abs(breakevenRewardRisk(0.5109) - 0.9573) < 1e-3);
  // Strategy A from the book: E = 0.6R, sd 1.96R needs 66 trades; half the edge needs 264.
  assert.equal(tradesNeeded(0.6, 1.96), 66);
  assert.equal(tradesNeeded(0.3, 1.96), 264);
  assert.equal(tradesNeeded(0, 1.96), null);
  // Sharpe years to significance: SR 1.0 -> 6 years, 0.5 -> 18, 1.5 -> 3.78.
  assert.equal(yearsToSignificance(1), 6);
  assert.equal(yearsToSignificance(0.5), 18);
  assert.ok(Math.abs(yearsToSignificance(1.5) - 3.7778) < 1e-3);
  assert.ok(Math.abs(sharpeSe(1, 100) - Math.sqrt(0.015)) < 1e-12);
  // Expected best Sharpe from N trials with no skill: sqrt(2 ln N).
  assert.ok(Math.abs(expectedMaxSharpe(100) - 3.0349) < 1e-3);
  assert.ok(Math.abs(expectedMaxSharpe(1000) - 3.7169) < 1e-3);
  assert.equal(expectedMaxSharpe(1), 0);
  // Research Engine luck threshold: (sqrt(2 ln N) + z) / sqrt(T).
  const plain = luckThreshold(100000, 5, { z: 0 });
  assert.ok(Math.abs(plain - Math.sqrt(2 * Math.log(100000)) / Math.sqrt(5)) < 1e-12);
  const margined = luckThreshold(100000, 5, { z: 2 });
  assert.ok(Math.abs(margined - plain - 2 / Math.sqrt(5)) < 1e-12);
  assert.ok(luckThreshold(500000, 5) > luckThreshold(100000, 5), "more attempts raise the bar");
  assert.ok(luckThreshold(100000, 10) < luckThreshold(100000, 5), "more years lower the bar");
  assert.ok(sortino([0.02, -0.01, 0.03, -0.005]) > 0);
  assert.equal(sortino([0.02, 0.01]), 0, "no losing trade gives no downside deviation");
  assert.equal(sortino([]), 0);
});

test("normal distribution, PSR and DSR penalise multiple testing", () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-9);
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-4);
  assert.ok(Math.abs(normalInv(0.975) - 1.95996) < 1e-4);
  assert.ok(Math.abs(normalInv(0.95) - 1.64485) < 1e-4);
  const one = psr(0.1, 0, 250, 0, 3);
  assert.ok(one > 0.9, "a per-trade Sharpe of 0.1 over 250 trades looks significant on its own");
  const spread = 0.05;
  const hundred = dsr(0.1, 250, { trials: 100, srSd: spread });
  const thousand = dsr(0.1, 250, { trials: 1000, srSd: spread });
  assert.ok(hundred < one, "a search of 100 trials lowers the deflated Sharpe");
  assert.ok(thousand < hundred, "a search of 1000 trials lowers it more");
  assert.equal(dsr(0.1, 1), 0);
});

test("risk of ruin, t-stat and bootstrap intervals are deterministic", () => {
  // 40% win rate, +3R / -1R: theta about 0.369, cushion for 1% about 12.5R.
  const theta = adjustmentCoefficient({ winRate: 0.4, winR: 3, lossR: 1 });
  assert.ok(theta > 0.3 && theta < 0.45);
  assert.ok(Math.abs(cushionForRuin(theta, 0.01) - 12.5) < 1.2);
  assert.ok(ruinProbability(theta, 10) < 0.05);
  assert.equal(adjustmentCoefficient({ winRate: 0.4, winR: 1, lossR: 1 }), 0, "no positive edge gives no cushion");
  assert.equal(cushionForRuin(0, 0.01), Infinity);
  const returns = [0.5, -1, 2, -1, 1.5, -1, 0.25, -1, 2.5, -1, 0.75, -1];
  assert.equal(tStat(returns), tStat(returns));
  assert.ok(tStat(returns) > 0);
  const ci = bootstrapMeanCI(returns, { runs: 300, seed: 7 });
  const again = bootstrapMeanCI(returns, { runs: 300, seed: 7 });
  assert.deepEqual(ci, again);
  assert.ok(ci[0] <= ci[1]);
  const p = signFlipPValue(returns, { runs: 300, seed: 7 });
  assert.ok(p >= 0 && p <= 1);
  assert.deepEqual(bootstrapMeanCI([]), [0, 0]);
  assert.equal(annualSharpe(returns, 0), 0);
});

test("rAudit reports expectation in R, costs in R and break-even", () => {
  const trades = [
    { net: 3, risk: 1, fees: 0.1 }, { net: -1, risk: 1, fees: 0.1 }, { net: 3, risk: 1, fees: 0.1 },
    { net: -1, risk: 1, fees: 0.1 }, { net: -1, risk: 1, fees: 0.1 }, { net: 2, risk: 1, fees: 0.1 }
  ];
  const audit = rAudit(trades);
  assert.equal(audit.tradeCount, 6);
  assert.equal(audit.meanR, 0.8333);
  assert.equal(audit.costR, 0.1);
  assert.equal(audit.avgWinR, 2.6667);
  assert.ok(audit.breakEvenWinRate > 0.27 && audit.breakEvenWinRate < 0.35);
  assert.equal(audit.longestLossRun, 2);
  assert.ok(audit.cushion1pctR > 0);
  assert.deepEqual(rAudit([]), { tradeCount: 0 });
});

test("backtester records risk and R, fills gaps at the open and compares to buy-and-hold", () => {
  const bars = waveBars(600);
  const config = { entry: "EMA_CROSS", exit: "FIXED_TP_SL", timeframe: "5m", stop: 0.01, sizing: "RISK_CAPPED", filter: "NONE" };
  const result = evaluateConfig(bars, config, { costs: COST_MODELS.zero });
  assert.ok(result.trades.length > 0);
  for (const trade of result.trades.slice(0, 5)) {
    assert.ok(trade.risk > 0, "risk in euro is stored per trade");
    assert.ok(Math.abs(trade.r - trade.net / trade.risk) < 1e-9);
  }
  // Gap through the stop: a bar that opens far below the stop fills at the open.
  const gapped = bars.map((bar, i) => (i === 0 ? bar : { ...bar, timestamp: bar.timestamp }));
  const crashIndex = result.trades[0].entryIndex + 3;
  gapped[crashIndex] = { ...gapped[crashIndex], open: gapped[crashIndex - 1].close * 0.9, low: gapped[crashIndex - 1].close * 0.88, high: gapped[crashIndex - 1].close * 1.001 };
  const after = evaluateConfig(gapped, config, { costs: COST_MODELS.zero });
  const stopped = after.trades.find((trade) => trade.entryIndex === result.trades[0].entryIndex && trade.reason === "stop");
  assert.ok(stopped, "the crash bar closes the trade at the stop");
  assert.ok(stopped.exitPrice <= gapped[crashIndex].open + 1e-9, "gap fills at the open, not at the better stop price");
  const bench = buyAndHoldReturn(bars, 100, 400);
  assert.ok(Math.abs(bench - (bars[399].close / bars[100].open - 1)) < 1e-12);
  assert.equal(buyAndHoldReturn(bars, 0, 1), 0);
  const tests = robustness(bars, config, { costs: COST_MODELS.zero });
  assert.ok(tests.every((row) => typeof row.positive === "boolean"));
  // Luck gate: a Sharpe below the luck bar gives REVIEW, above it can KEEP.
  const strong = { tradeCount: 300, maxDrawdown: 0.1, profitFactor: 1.4, expectancy: 5, stability: 0.7, netReturn: 0.3 };
  const oos = { tradeCount: 80, maxDrawdown: 0.08, profitFactor: 1.2, expectancy: 3, stability: 0.6, netReturn: 0.1 };
  const base = { inSample: strong, outOfSample: oos, stress: { netReturn: 0.02 }, sensitivity: { tested: 4, positive: 3, score: 0.75 }, robustness: [{ test: "slippage_x2", positive: true }], bootstrap: { p05: START_EQUITY + 1000, worstDrawdown95: 0.1 } };
  const below = classify({ ...base, luck: { sharpeAnnual: 0.8, luckBar: 3.1 } });
  assert.equal(below.decision, "REVIEW");
  assert.ok(below.reasons.includes("BELOW_LUCK_BAR"));
  assert.equal(classify({ ...base, luck: { sharpeAnnual: 3.5, luckBar: 3.1 } }).decision, "KEEP");
});

test("fill jitter, look-ahead nudge, gate hash and the new review reasons work", () => {
  const bars = waveBars(600);
  const config = { entry: "EMA_CROSS", exit: "FIXED_TP_SL", timeframe: "5m", stop: 0.01, sizing: "FIXED_CASH", filter: "NONE" };
  const frag = fragility(bars, config, { costs: COST_MODELS.realistic });
  assert.equal(frag.tested, 5);
  assert.equal(frag.pass, frag.positive >= 4);
  assert.equal(fragility(bars, config, { costs: COST_MODELS.zero }).tested, 5);
  const nudge = lookaheadNudge(bars, config, { costs: COST_MODELS.realistic });
  assert.equal(nudge.identical, true, "changing a later bar never changes trades closed before it");
  assert.equal(nudge.cuts, 2);
  assert.ok(nudge.checked > 0);
  assert.match(POLICY_HASH, /^[0-9a-f]{64}$/);
  assert.equal(POLICY_HASH, POLICY_HASH);
  assert.equal(POLICY.minOosReturn, 0);
  const strong = { tradeCount: 300, maxDrawdown: 0.1, profitFactor: 1.4, expectancy: 5, stability: 0.7, netReturn: 0.3 };
  const oos = { tradeCount: 80, maxDrawdown: 0.08, profitFactor: 1.2, expectancy: 3, stability: 0.6, netReturn: 0.1 };
  const base = { inSample: strong, outOfSample: oos, stress: { netReturn: 0.02 }, sensitivity: { tested: 4, positive: 3, score: 0.75 }, robustness: [{ test: "slippage_x2", positive: true }], bootstrap: { p05: START_EQUITY + 1000, worstDrawdown95: 0.1 } };
  const jitter = classify({ ...base, fragility: { tested: 5, positive: 3, pass: false } });
  assert.equal(jitter.decision, "REVIEW");
  assert.ok(jitter.reasons.includes("FRAGILE_FILL_JITTER"));
  const peek = classify({ ...base, lookahead: { checked: 5, identical: false } });
  assert.equal(peek.decision, "REJECT");
  assert.ok(peek.reasons.includes("LOOKAHEAD_DETECTED"));
  const card = classify({ ...base, card: { ok: false, reasons: ["entry_without_numbers"] } });
  assert.equal(card.decision, "REVIEW");
  assert.ok(card.reasons.includes("RULE_CARD_INVALID"));
  assert.equal(classify({ ...base, fragility: { tested: 5, positive: 4, pass: true }, lookahead: { checked: 5, identical: true }, card: { ok: true, reasons: [] } }).decision, "KEEP");
});

test("holdout vault stores one look per strategy and survives a bad file", () => {
  const dir = mkdtempSync(join(tmpdir(), "ck-holdout-"));
  const file = join(dir, "holdout.json");
  assert.deepEqual(loadHoldout(file), { version: 1, updatedAt: null, looked: {} });
  const store = loadHoldout(file);
  store.looked.abc = { firstLookAt: "2026-12-21T17:00:00.000Z", outOfSample: { netReturn: 0.05 } };
  saveHoldout(file, store, new Date("2026-12-21T17:00:00Z"));
  const loaded = loadHoldout(file);
  assert.equal(loaded.looked.abc.outOfSample.netReturn, 0.05);
  assert.equal(loaded.updatedAt, "2026-12-21T17:00:00.000Z");
  writeFileSync(file, "[]");
  assert.deepEqual(loadHoldout(file), { version: 1, updatedAt: null, looked: {} });
  const journal = { experiments: [{ id: "a" }, { id: "b" }] };
  assert.match(journalFingerprint(journal), /^[0-9a-f]{64}$/);
  assert.notEqual(journalFingerprint(journal), journalFingerprint({ experiments: [{ id: "a" }, { id: "c" }] }));
});

test("experiment journal keeps a rising trial counter and survives a bad file", () => {
  const dir = mkdtempSync(join(tmpdir(), "ck-journal-"));
  const file = join(dir, "experiments.json");
  const report = (kept) => ({ generatedAt: "2026-12-21T16:00:00.000Z", strategySpace: "strategy_space_v1", funnel: { candidates: 100000, evaluated: 180000, passedInSampleFilters: 1100, kept, review: 0, rejected: 30 } });
  const first = recordExperiment(report(0), { file, at: new Date("2026-12-21T16:00:00Z") });
  assert.equal(first.entry.trialsTotal, 180000);
  assert.equal(first.entry.luckBar, luckBarFor(180000));
  const second = recordExperiment(report(1), { file, at: new Date("2026-12-22T16:00:00Z") });
  assert.equal(second.entry.trialsTotal, 360000);
  assert.equal(second.journal.experiments.length, 2);
  assert.ok(second.entry.luckBar > first.entry.luckBar, "more attempts raise the bar");
  const loaded = loadJournal(file);
  assert.equal(loaded.trialsTotal, 360000);
  writeFileSync(file, "{ not json");
  assert.deepEqual(loadJournal(file), emptyJournal());
  assert.deepEqual(loadJournal(join(dir, "missing.json")), emptyJournal());
});
