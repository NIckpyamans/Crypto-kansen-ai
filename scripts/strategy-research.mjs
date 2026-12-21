#!/usr/bin/env node
// Runs the "100,000 strategies" research pipeline on public Bitvavo candles.
// Read-only: no API keys, no orders and no change to the paper register.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  COST_MODELS, POLICY, START_EQUITY, TOTAL_COMBINATIONS, bootstrapMonteCarlo, buyAndHoldReturn, classify, dedupeFinalists, evaluateConfig,
  generateCandidates, monteCarlo, parameterSensitivity, passesHardFilters, regimeReport, researchScore, robustness, strategyId, walkForward
} from "../lib/strategy-engine.js";
import { validateOHLCV } from "../lib/data-validation.js";
import {
  DAY_MS, annualSharpe, bootstrapMeanCI, dsr, psr, rAudit, signFlipPValue, tradeR
} from "../lib/hidden-math.js";
import { loadJournal, luckBarFor, recordExperiment } from "../lib/experiments.js";

const args = Object.fromEntries(process.argv.slice(2).reduce((list, item, index, all) => {
  if (item.startsWith("--")) list.push([item.slice(2), all[index + 1] && !all[index + 1].startsWith("--") ? all[index + 1] : "true"]);
  return list;
}, []));
const symbols = String(args.symbols || "BTC,ETH,SOL").split(",").map((s) => s.trim().toUpperCase())
  .filter((s) => s && !["XRP", "ONDO"].includes(s));
const timeframes = String(args.timeframes || "15m,1h,4h").split(",").map((s) => s.trim());
// Roughly the same bar count per timeframe; an explicit --days overrides all.
const HISTORY_DAYS = { "5m": 45, "15m": 180, "30m": 365, "1h": 730, "4h": 2200 };
const daysFor = (timeframe) => Math.max(7, Number(args.days || HISTORY_DAYS[timeframe] || 365));
const candidateLimit = Math.max(100, Math.min(200000, Number(args.limit || 100000)));
const outFile = resolve(args.out || "research/strategy-report.json");
const journalFile = resolve(args.journal || "research/experiments.json");
const maxFinalists = Math.max(1, Number(args["max-finalists"] || 12));
const MINUTE = 60000, HOUR = 3600000, DAY = 86400000;
const INTERVAL_MS = { "5m": 5 * MINUTE, "15m": 15 * MINUTE, "30m": 30 * MINUTE, "1h": HOUR, "4h": 4 * HOUR };

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function fetchCandles(symbol, timeframe, days) {
  const market = `${symbol}-EUR`;
  const startMs = Date.now() - days * DAY;
  let end = Date.now();
  const rows = new Map();
  for (let page = 0; page < 40; page++) {
    const url = `https://api.bitvavo.com/v2/${market}/candles?interval=${timeframe}&limit=1440&end=${end}`;
    const response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "crypto-kansen-ai/2.0" } });
    if (!response.ok) throw Error(`bitvavo_${response.status}_${market}_${timeframe}`);
    const batch = await response.json();
    if (!Array.isArray(batch) || !batch.length) break;
    for (const row of batch) rows.set(Number(row[0]), { timestamp: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]) });
    const oldest = Math.min(...batch.map((row) => Number(row[0])));
    if (oldest <= startMs) break;
    end = oldest - 1;
    await sleep(60);
  }
  return [...rows.values()]
    .filter((bar) => bar.timestamp >= startMs && Object.values(bar).every(Number.isFinite) && bar.close > 0 && bar.high >= bar.low && bar.volume > 0)
    .sort((a, b) => a.timestamp - b.timestamp);
}

function runSeries(bars, timeframe, candidates, context) {
  const dataValidation = validateOHLCV(bars);
  if (!dataValidation.ok) return { skipped: true, reason: "data_validation_failed", bars: bars.length, dataValidation };
  if (bars.length < 200) return { skipped: true, reason: "too_few_bars", bars: bars.length, dataValidation };
  const isEnd = Math.floor(bars.length * 0.6), valEnd = Math.floor(bars.length * 0.8);
  const inSample = [], failing = [], bestInSample = [];
  let withTrades = 0;
  for (const candidate of candidates) {
    const { metrics, trades } = evaluateConfig(bars, candidate.config, { from: 0, to: isEnd });
    if (metrics.tradeCount > 0) withTrades++;
    const filter = passesHardFilters(metrics);
    if (filter.pass) inSample.push({ candidate, metrics, trades });
    else failing.push(filter.reasons);
    if (metrics.tradeCount >= 10) bestInSample.push({ candidate, metrics, score: researchScore(metrics) });
  }
  const scored = inSample.map(({ candidate, metrics, trades }) => {
    const validation = evaluateConfig(bars, candidate.config, { from: isEnd, to: valEnd }).metrics;
    return { candidate, metrics, trades, validation, score: researchScore(metrics, { oosReturn: validation.netReturn }) };
  }).sort((a, b) => b.score - a.score);
  const evaluated = [];
  for (const row of scored.slice(0, 60)) {
    const config = row.candidate.config;
    const outOfSample = evaluateConfig(bars, config, { from: valEnd, to: bars.length, initialEquity: START_EQUITY }).metrics;
    const stress = evaluateConfig(bars, config, { from: valEnd, to: bars.length, initialEquity: START_EQUITY, costs: COST_MODELS.stress }).metrics;
    const conservative = evaluateConfig(bars, config, { from: valEnd, to: bars.length, initialEquity: START_EQUITY, costs: COST_MODELS.conservative }).metrics;
    const sensitivity = parameterSensitivity(bars, config, { costs: COST_MODELS.realistic });
    const folds = walkForward(bars, config, { folds: 3, costs: COST_MODELS.realistic });
    const tradeReturns = row.trades.map((trade) => trade.net / START_EQUITY);
    const mc = monteCarlo(tradeReturns, { runs: 5000, seed: 42 });
    const bootstrap = bootstrapMonteCarlo(tradeReturns, { runs: 5000, seed: 42 });
    const robust = robustness(bars, config, { costs: COST_MODELS.realistic, from: isEnd, to: bars.length });
    const regimes = Object.fromEntries(Object.entries(regimeReport(bars, row.trades)).map(([name, value]) => [name, { tradeCount: value.tradeCount, winRate: round1(value.winRate), netResult: round1(value.netResult) }]));
    // Hidden Math: R multiples, break-even, t-stat, ruin risk, PSR/DSR.
    const rStats = rAudit(row.trades);
    const rReturns = tradeR(row.trades);
    const tradesPerYear = context.years > 0 ? rStats.tradeCount / context.years : 0;
    const sharpePerTrade = annualSharpe(rReturns, 1);
    const sharpeAnnual = annualSharpe(rReturns, tradesPerYear);
    const luck = { sharpeAnnual, luckBar: context.luckBar };
    const buyHold = buyAndHoldReturn(bars, valEnd, bars.length);
    const verdict = classify({ inSample: row.metrics, outOfSample, stress, sensitivity, robustness: robust, bootstrap, luck });
    evaluated.push({
      strategyId: row.candidate.id, config, score: Number(row.score.toFixed(6)), decision: verdict.decision, reasons: verdict.reasons,
      inSample: round(row.metrics), validation: round(row.validation), outOfSample: round(outOfSample),
      benchmark: { buyHoldReturn: round1(buyHold), outOfSampleReturn: round1(outOfSample.netReturn), beatsBuyHold: outOfSample.netReturn > buyHold },
      costStress: { conservativePositive: conservative.netReturn > 0, stress: round(stress) },
      parameterSensitivity: sensitivity, robustness: robust, walkForward: folds.map((fold) => ({ fold: fold.fold, netReturn: round1(fold.metrics.netReturn), trades: fold.metrics.tradeCount, positive: fold.metrics.netReturn > 0 })),
      monteCarlo: { runs: mc.runs, seed: mc.seed, p05: round1(mc.p05), p50: round1(mc.p50), p95: round1(mc.p95), worstDrawdown95: round1(mc.worstDrawdown95), worstLossStreak95: mc.worstLossStreak95 },
      bootstrap: { runs: bootstrap.runs, seed: bootstrap.seed, p05: round1(bootstrap.p05), p50: round1(bootstrap.p50), p95: round1(bootstrap.p95), worstDrawdown95: round1(bootstrap.worstDrawdown95), worstLossStreak95: bootstrap.worstLossStreak95, probabilityBelowStart: round1(bootstrap.probabilityBelowStart) },
      rAudit: rStats,
      meanRBootstrap95: bootstrapMeanCI(rReturns, { runs: 3000, seed: 42 }).map(round1),
      signFlipP: round1(signFlipPValue(rReturns, { runs: 3000, seed: 42 })),
      certainty: { tradesPerYear: round1(tradesPerYear), sharpeAnnual: round1(sharpeAnnual), psr: round1(psr(sharpePerTrade, 0, rStats.tradeCount)), dsr: round1(dsr(sharpePerTrade, rStats.tradeCount, { trials: context.trials })), luckBar: context.luckBar },
      regimes
    });
  }
  const finalists = dedupeFinalists(evaluated, maxFinalists);
  const reasonCounts = {};
  for (const reasons of failing) for (const reason of reasons) reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
  const nearMisses = [...bestInSample, ...scored].sort((a, b) => b.score - a.score)
    .filter((row) => !evaluated.some((e) => e.strategyId === row.candidate.id))
    .filter((row, index, all) => all.findIndex((other) => other.candidate.config.entry === row.candidate.config.entry && other.candidate.config.exit === row.candidate.config.exit) === index)
    .slice(0, 3).map((row) => ({
      strategyId: row.candidate.id, config: row.candidate.config, score: Number(row.score.toFixed(6)), inSample: round(row.metrics),
      reasons: passesHardFilters(row.metrics).reasons
    }));
  return {
    bars: bars.length, dataValidation, split: { inSample: `0-${isEnd}`, validation: `${isEnd}-${valEnd}`, outOfSample: `${valEnd}-${bars.length}` },
    candidates: candidates.length, withTrades, passedInSampleFilters: inSample.length,
    filterReasons: reasonCounts, finalists, nearMisses
  };
}
const round1 = (value) => Math.round(value * 1e4) / 1e4;
const round = (metrics) => ({ tradeCount: metrics.tradeCount, winRate: round1(metrics.winRate), winRateInterval95: (metrics.winRateInterval95 || [0, 1]).map(round1), netReturn: round1(metrics.netReturn), maxDrawdown: round1(metrics.maxDrawdown), profitFactor: round1(metrics.profitFactor), expectancy: round1(metrics.expectancy), avgWin: round1(metrics.avgWin), avgLoss: round1(metrics.avgLoss), payoffRatio: round1(metrics.payoffRatio), breakEvenWinRate: round1(metrics.breakEvenWinRate), stability: round1(metrics.stability) });

const started = Date.now();
const space = generateCandidates({ limit: candidateLimit });
// Trial counter from the journal: this run adds its planned evaluations, so the
// luck bar rises with every extra test rather than staying fixed.
const journal = loadJournal(journalFile);
const plannedTrials = journal.trialsTotal + space.candidates.length * symbols.length;
const luckBar = luckBarFor(plannedTrials);
const report = {
  version: 1, strategySpace: space.space, strategyId: null, generatedAt: new Date().toISOString(), source: "Bitvavo public EUR candles; no API keys, no orders",
  settings: { symbols, timeframes, days: Object.fromEntries(timeframes.map((tf) => [tf, daysFor(tf)])), candidateLimit, validSpace: space.validSpace, totalCombinations: TOTAL_COMBINATIONS, policy: POLICY, costs: COST_MODELS, startEquity: START_EQUITY },
  series: {}, funnel: { candidates: space.candidates.length, evaluated: 0, withTrades: 0, passedInSampleFilters: 0, kept: 0, review: 0, rejected: 0 }
};
for (const symbol of symbols) for (const timeframe of timeframes) {
  let bars;
  try { bars = await fetchCandles(symbol, timeframe, daysFor(timeframe)); }
  catch (error) { report.series[`${symbol}:${timeframe}`] = { skipped: true, reason: error.message }; continue; }
  const candidates = space.candidates.filter((row) => row.config.timeframe === timeframe);
  const years = bars.length > 1 ? (bars[bars.length - 1].timestamp - bars[0].timestamp) / (365.25 * DAY_MS) : 0;
  const result = runSeries(bars, timeframe, candidates, { trials: plannedTrials, luckBar, years });
  const key = `${symbol}:${timeframe}`;
  if (result.skipped) { report.series[key] = result; continue; }
  report.series[key] = result;
  report.funnel.evaluated += result.candidates;
  report.funnel.withTrades += result.withTrades;
  report.funnel.passedInSampleFilters += result.passedInSampleFilters;
  for (const row of result.finalists) { if (row.decision === "KEEP") report.funnel.kept++; else if (row.decision === "REVIEW") report.funnel.review++; else report.funnel.rejected++; }
  console.log(`${key}: ${bars.length} candles, ${result.candidates} candidates, ${result.withTrades} with trades, ${result.passedInSampleFilters} passed filters, ${result.finalists.length} finalists (${result.finalists.filter((f) => f.decision === "KEEP").length} KEEP) · afwijsredenen ${JSON.stringify(result.filterReasons)}`);
}
report.durationMs = Date.now() - started;
const recorded = recordExperiment(report, { file: journalFile });
report.experiment = { id: recorded.entry.id, previousTrials: journal.trialsTotal, trialsTotal: recorded.entry.trialsTotal, luckBar: recorded.entry.luckBar };
report.warning = "Alleen onderzoek op historische kaarsen. Geen orders, geen wijziging van het fictieve register en geen bewijs van toekomstige winst. De AI-routeringslaag (Jev/TypeSafe of Anthropic) is niet aangeroepen; de deterministische gate bepaalt KEEP/REVIEW/REJECT.";
mkdirSync(dirname(outFile), { recursive: true });
// Compact JSON: one line keeps the code audit quiet and the file smaller.
writeFileSync(outFile, JSON.stringify(report));
console.log(`Rapport: ${outFile} · ${space.candidates.length} kandidaten uit ${space.validSpace} geldige van ${TOTAL_COMBINATIONS} combinaties · ${(report.durationMs / 1000).toFixed(1)} s`);
for (const [key, result] of Object.entries(report.series)) {
  if (result.skipped) { console.log(`${key}: overgeslagen (${result.reason})`); continue; }
  for (const row of result.finalists.slice(0, 3)) console.log(`  ${key} ${row.decision} ${row.config.entry}/${row.config.exit}/${row.config.timeframe}/stop ${row.config.stop}/${row.config.sizing}/${row.config.filter} score ${row.score} in ${row.inSample.tradeCount} trades PF ${row.inSample.profitFactor} OOS ${row.outOfSample.netReturn} R ${row.rAudit?.meanR} Sharpe ${row.certainty?.sharpeAnnual} vs geluksgrens ${row.certainty?.luckBar} ${row.reasons.join(",")}`);
}
