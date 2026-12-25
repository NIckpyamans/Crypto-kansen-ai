import test from "node:test";
import assert from "node:assert/strict";
import { SHADOW_PORTFOLIOS, SHADOW_STATE_VERSION, normalizeShadowPortfolios, shadowTrackedSymbols, summarizeShadowPortfolios, updateShadowPortfolios } from "../lib/shadow-portfolios.js";
import { evaluateTrades } from "../lib/shadow-evaluation.js";
import { ENTRY_RULE_VERSION } from "../lib/paper-entry-rules.js";
import { advancePaperTrial } from "../lib/engine.js";
import { initialLedger } from "../lib/paper.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const MIN = 60000, HOUR = 3600000, BAR = 5 * MIN, DAY = 24 * HOUR;
const frame = { available: true, close: 101, ema20: 100, ema50: 99, bullish: true, rsi: 58, volumeRatio: 2 };
const technical = { available: true, aligned: true, structure: true, volumeConfirmed: true, fiveMinute: frame, fifteenMinute: frame, oneHour: frame, fourHour: frame, oneDay: frame };
const strongFrame = { ...frame, breakout: true };
const weakFrame = { ...frame, close: 95, ema20: 100, ema50: 101, bullish: false, breakout: false };
const variantTechnical = (overrides = {}) => ({
  available: true, aligned: true, structure: true, volumeConfirmed: true,
  fiveMinute: strongFrame, fifteenMinute: strongFrame, oneHour: frame, fourHour: frame, oneDay: frame,
  ...overrides
});
const candles = Array.from({ length: 30 }, (_, i) => ({ timestamp: NOW - (30 - i) * BAR, open: 99, high: 100.5, low: 98.5, close: 100, volume: 20 }));
const breakoutCandles = (lastVolume = 40) => Array.from({ length: 30 }, (_, i) => (
  i === 29
    ? { timestamp: NOW - (30 - i) * BAR, open: 100.2, high: 102, low: 100.1, close: 101.5, volume: lastVolume }
    : { timestamp: NOW - (30 - i) * BAR, open: 99, high: 100, low: 98.5, close: 99.5, volume: 20 }
));
const quote = (bid, ask, at = NOW, symbol = "SOL") => ({ symbol, bid, ask, at });
const waitRule = { action: "wait", reason: "too-far-from-level", level: 99, closedAt: NOW - BAR, relativeVolume: 2 };
const allowRule = { action: "allow", reason: "volume-breakout", level: 99, closedAt: NOW - BAR, relativeVolume: 2 };
const candidate = (overrides = {}) => ({
  symbol: "SOL", momentumAligned: true, verticalMove: false, plan: { valid: true }, confirmed: true,
  entryRule: allowRule, baselineConfirmed: true, technical, externalCheck: { status: "ok" }, eligible: true,
  quote: quote(99.9, 100), ...overrides
});
const defaultTracked = (overrides = {}) => ({ SOL: { symbol: "SOL", technical, candles, externalCheck: { status: "ok" }, eligible: true, ...overrides } });
function mkMarket({ regime = "risk-on", q = quote(99.9, 100), cand, candidates, candidatePool, quotes, tracked, health = { entryReady: true }, entryPolicyVersion = ENTRY_RULE_VERSION } = {}) {
  const chosen = cand || candidate({ quote: q });
  return { regime, health, entryPolicyVersion, candidates: candidates || [chosen], candidatePool: candidatePool || [],
    quotes: quotes || { SOL: q }, tracked: tracked || defaultTracked(), universe: { decisions: [{ symbol: "SOL", reasons: [] }] } };
}
const scan = (state, market, now = NOW, options = { entryAllowed: true }) => updateShadowPortfolios(state, market, now, options);
const item = (state, id) => state.items[id];
const trade = (net, index) => ({ symbol: "SOL", openedAt: NOW - (index + 2) * MIN, closedAt: NOW - (index + 1) * MIN, entry: 100, exit: net >= 0 ? 106 : 99, net, reason: net >= 0 ? "target" : "stop", regime: "risk-on" });
function stateWith(id, trades, extra = {}) {
  const base = normalizeShadowPortfolios();
  base.since = NOW - HOUR;
  base.items[id] = { ...base.items[id], trades, tradesCount: trades.length, realized: trades.reduce((sum, row) => sum + row.net, 0),
    cash: 50 + trades.reduce((sum, row) => sum + row.net, 0), wins: trades.filter((row) => row.net > 0).length,
    losses: trades.filter((row) => row.net < 0).length, ...extra };
  return base;
}

test("eleven proefportfolios start at €50, add a cash benchmark and reset old v1 or €5 measurements", () => {
  assert.equal(SHADOW_PORTFOLIOS.length, 11);
  assert.deepEqual(SHADOW_PORTFOLIOS.map((def) => def.id), ["control", "early", "risk-on", "cautious", "half-size", "atr-stop", "trailing-stop", "trend-hold", "no-slow-trend", "no-hour-filter", "low-volume"]);
  const old = { version: 1, since: 111, items: { early: { trades: [trade(0.2, 0)] } } };
  const migrated = normalizeShadowPortfolios(old);
  assert.equal(migrated.version, SHADOW_STATE_VERSION);
  assert.equal(migrated.since, null);
  assert.equal(migrated.items.early.trades.length, 0);
  const legacy = { version: 2, since: 111, items: { early: { initialCash: 5, cash: 4.4, trades: [trade(0.2, 0)] } } };
  const migratedLegacy = normalizeShadowPortfolios(legacy);
  assert.equal(migratedLegacy.since, null);
  assert.equal(migratedLegacy.items.early.initialCash, 50);
  assert.equal(migratedLegacy.items.early.cash, 50);
  assert.equal(migratedLegacy.items.early.trades.length, 0);
  const source = { version: 2, since: null, items: {} };
  const snapshot = structuredClone(source);
  const state = scan(source, mkMarket({ regime: "risk-off", candidates: [] }), NOW);
  assert.deepEqual(source, snapshot, "input is not mutated");
  assert.equal(state.since, NOW);
  for (const def of SHADOW_PORTFOLIOS) assert.equal(item(state, def.id).cash, 50);
  const summary = summarizeShadowPortfolios(state, new Map(), NOW + MIN);
  assert.equal(summary.version, 3);
  assert.equal(summary.items.length, 11);
  assert.equal(summary.benchmark.id, "cash");
  assert.equal(summary.benchmark.netPnl, 0);
  assert.equal(summary.benchmark.curve.length, 2);
  assert.match(summary.evaluationRule, /95%-band/);
  assert.equal(summary.minTrades, 30);
  assert.equal(summary.maxTrades, 50);
  assert.equal(summary.maxDays, 30);
});

test("the control variant follows the paperbot through publish, fill and close", () => {
  let paper = { ...initialLedger(), startedAt: NOW - 1000, endsAt: NOW + 8 * DAY, cadence: { ready: true, lastAt: NOW, streak: 12, checks: 12, daily: {} } };
  let shadow = null;
  const steps = [
    { at: NOW, q: quote(99.9, 100, NOW) },
    { at: NOW + MIN, q: quote(100.1, 100.2, NOW + MIN) },
    { at: NOW + 2 * MIN, q: quote(106, 106.1, NOW + 2 * MIN) }
  ];
  for (const step of steps) {
    const market = mkMarket({ q: step.q, cand: candidate({ quote: step.q }) });
    paper = advancePaperTrial(paper, market, step.at);
    shadow = scan(shadow, market, step.at);
    const control = item(shadow, "control");
    assert.equal(control.pending?.symbol || null, paper.pending?.symbol || null);
    assert.equal(control.position?.symbol || null, paper.position?.symbol || null);
    assert.ok(Math.abs(control.cash - paper.cash) < 1e-9, "cash matches the paperbot");
    if (paper.position) {
      assert.ok(Math.abs(control.position.entry - paper.position.entry) < 1e-9);
      assert.ok(Math.abs(control.position.units - paper.position.units) < 1e-9);
    }
  }
  assert.equal(paper.events.filter((event) => event.type === "closed").length, 1);
  assert.equal(item(shadow, "control").tradesCount, 1);
  assert.equal(item(shadow, "control").wins, 1);
  assert.equal(item(shadow, "control").positions, undefined);
});

test("early skips the entry-timing rule, risk-on needs risk-on and cautious halves the risk", () => {
  const earlyQuote = quote(99.9, 100, NOW);
  const earlyCand = candidate({ confirmed: false, entryRule: waitRule, quote: earlyQuote });
  let shadow = scan(null, mkMarket({ regime: "neutral", q: earlyQuote, cand: earlyCand }), NOW);
  assert.equal(item(shadow, "early").pending?.symbol, "SOL");
  assert.equal(item(shadow, "control").pending, null);
  assert.equal(item(shadow, "risk-on").pending, null);
  assert.equal(item(shadow, "cautious").pending, null);
  const q1 = quote(100.1, 100.2, NOW + MIN);
  shadow = scan(shadow, mkMarket({ regime: "neutral", q: q1, cand: candidate({ confirmed: false, entryRule: waitRule, quote: q1 }) }), NOW + MIN);
  assert.equal(item(shadow, "early").position?.symbol, "SOL", "early fills without checkPendingEntry");

  const neutralQuote = quote(99.9, 100, NOW);
  const neutral = scan(null, mkMarket({ regime: "neutral", q: neutralQuote }), NOW);
  assert.ok(item(neutral, "control").pending);
  assert.ok(item(neutral, "cautious").pending);
  assert.equal(item(neutral, "risk-on").pending, null, "risk-on waits for CHIEF risk-on");
  assert.ok(item(neutral, "early").pending);
  const riskOn = scan(null, mkMarket({ regime: "risk-on", q: neutralQuote }), NOW);
  assert.ok(item(riskOn, "risk-on").pending);

  const fillQuote = quote(100.1, 100.2, NOW + MIN);
  const filled = scan(neutral, mkMarket({ q: fillQuote, cand: candidate({ quote: fillQuote }) }), NOW + MIN);
  const controlPos = item(filled, "control").position, cautiousPos = item(filled, "cautious").position;
  assert.ok(controlPos && cautiousPos);
  assert.ok(Math.abs(controlPos.allocation - 50) < 1e-9);
  assert.ok(cautiousPos.allocation > 35.8 && cautiousPos.allocation < 35.95, "1% risk sizes the position below the full cash");
  assert.ok(Math.abs(item(filled, "half-size").position.allocation - 25) < 1e-9, "the half-size variant caps the allocation at 50% of cash");
  assert.equal(shadowTrackedSymbols(filled).includes("SOL"), true);
  const openSummary = summarizeShadowPortfolios(filled, new Map([["SOL", quote(100.1, 100.2, NOW + MIN)]]), NOW + MIN);
  const cautiousOpen = openSummary.items.find((row) => row.id === "cautious");
  assert.ok(Math.abs(cautiousOpen.curve.at(-1).value - cautiousOpen.equity) < 0.01, "the curve ends at equity with an open position");
  assert.ok(cautiousOpen.drawdownPct < 2, "an open position must not look like a 50% crash");
});

test("exits, costs, execution metrics and per-variant bot review work through the paper rules", () => {
  const q0 = quote(99.9, 100, NOW);
  let open = scan(null, mkMarket({ regime: "neutral", q: q0, cand: candidate({ confirmed: false, entryRule: waitRule, quote: q0 }) }), NOW);
  const q1 = quote(100.1, 100.2, NOW + MIN);
  open = scan(open, mkMarket({ regime: "neutral", q: q1, cand: candidate({ confirmed: false, entryRule: waitRule, quote: q1 }) }), NOW + MIN);
  assert.ok(item(open, "early").position);

  const closeAt = (q, now, tracked = defaultTracked(), regime = "neutral") => scan(structuredClone(open), mkMarket({ regime, q, now, cand: candidate({ confirmed: false, entryRule: waitRule, quote: q }), tracked }), now);
  const targetQ = quote(106, 106.1, NOW + 2 * MIN);
  const target = closeAt(targetQ, NOW + 2 * MIN);
  const targetItem = item(target, "early");
  assert.equal(targetItem.position, null);
  assert.equal(targetItem.tradesCount, 1);
  assert.equal(targetItem.wins, 1);
  assert.equal(targetItem.trades[0].reason, "target");
  assert.ok(targetItem.trades[0].net > 0);
  assert.ok(targetItem.trades[0].netLowFee > targetItem.trades[0].net, "0.15% maker costs leave more net result");
  assert.ok(targetItem.trades[0].netStressFee < targetItem.trades[0].net, "0.5% stress costs leave less net result");
  assert.ok(targetItem.trades[0].review.supporters.some((bot) => bot.id === "exit"));
  assert.equal(targetItem.trades[0].regime, "neutral");

  const stop = item(closeAt(quote(98, 98.1, NOW + 2 * MIN), NOW + 2 * MIN), "early");
  assert.equal(stop.trades[0].reason, "stop");
  assert.equal(stop.losses, 1);
  assert.ok(stop.trades[0].net < 0);

  const brokenTech = { ...technical, fiveMinute: { ...frame, bullish: false } };
  const broken = item(closeAt(quote(100.5, 100.6, NOW + 2 * MIN), NOW + 2 * MIN, defaultTracked({ technical: brokenTech })), "early");
  assert.equal(broken.trades[0].reason, "trend-break");
  const timedOut = item(closeAt(quote(100.5, 100.6, NOW + 72 * HOUR + MIN), NOW + 72 * HOUR + MIN), "early");
  assert.equal(timedOut.trades[0].reason, "timeout");

  const summary = summarizeShadowPortfolios(target, new Map([["SOL", targetQ]]), NOW + 3 * MIN);
  const early = summary.items.find((row) => row.id === "early");
  assert.equal(early.execution.trades, 1);
  assert.equal(early.execution.avgLatencyMs, 60000);
  assert.ok(Math.abs(early.execution.avgDriftPct - 0.2) < 0.01, "fill versus decision ask");
  assert.ok(Math.abs(early.execution.avgSpreadPct - 0.10005) < 0.001);
  assert.ok(early.execution.netLowFee > early.execution.netBaseFee);
  assert.ok(early.execution.lowFeeDelta > 0);
  assert.ok(early.execution.netStressFee < early.execution.netBaseFee);
  assert.ok(early.execution.stressFeeDelta < 0);
  assert.equal(early.evaluation.n, 1);
  assert.equal(early.evaluation.verdict, "onbeslist");
  assert.equal(early.regimes.neutral.n, 1);
  assert.ok(early.regimes.neutral.net > 0);
  assert.equal(early.reviewOutcomes.counts.closed, 1);
  assert.ok(early.reviewOutcomes.bots.every((bot) => bot.id !== "exit"));
  const risk = early.reviewOutcomes.bots.find((bot) => bot.id === "risk");
  assert.equal(risk.blocked.n, 1, "RISK blocked the early entry rule");
  assert.equal(risk.blocked.wrong, 1, "the trade won, so that block is scored wrong");
  assert.equal(early.drawdownPct, 0);
  assert.ok(early.curve.length >= 2);
});

test("risk limits block new entries, stop a variant at total loss and clear a daily block the next day", () => {
  const q = quote(99.9, 100, NOW);
  const daily = normalizeShadowPortfolios();
  daily.since = NOW - HOUR;
  daily.items.cautious.day = { day: "2026-12-21", net: -0.6 };
  const blocked = scan(daily, mkMarket({ q }), NOW);
  assert.equal(item(blocked, "cautious").blocked, "daily-loss");
  assert.equal(item(blocked, "cautious").pending, null);
  assert.ok(item(blocked, "control").pending, "control does not inherit the cautious limits");
  const nextDay = NOW + DAY;
  const nextQuote = quote(99.9, 100, nextDay);
  const reset = scan(blocked, mkMarket({ q: nextQuote }), nextDay);
  assert.equal(item(reset, "cautious").blocked, null);
  assert.ok(item(reset, "cautious").pending);

  const total = normalizeShadowPortfolios();
  total.since = NOW - HOUR;
  total.items.cautious.realized = -1.8;
  const stopped = scan(total, mkMarket({ q }), NOW);
  assert.equal(item(stopped, "cautious").blocked, "total-loss");
  assert.equal(item(stopped, "cautious").finishReason, "total-loss");
  assert.ok(item(stopped, "cautious").finishedAt);
  assert.ok(item(stopped, "control").pending);
});

test("fixed evaluation rules decide better, worse, unclear and automatic stop", () => {
  const positive = Array.from({ length: 30 }, (_, i) => trade(0.1, i));
  const negative = Array.from({ length: 30 }, (_, i) => trade(-0.1, i));
  const flat = Array.from({ length: 30 }, (_, i) => trade(i % 2 ? 0.1 : -0.1, i));
  assert.equal(evaluateTrades(positive.slice(0, 29)).status, "te weinig trades");
  assert.equal(evaluateTrades(positive).status, "beter");
  assert.ok(evaluateTrades(positive).lower > 0);
  assert.equal(evaluateTrades(negative).status, "slechter");
  assert.ok(evaluateTrades(negative).upper < 0);
  assert.equal(evaluateTrades(flat).status, "onbeslist");

  const q = quote(99.9, 100, NOW);
  const worse = scan(stateWith("control", negative), mkMarket({ q }), NOW);
  assert.equal(item(worse, "control").finishReason, "negative-edge");
  assert.ok(item(worse, "control").finishedAt);
  assert.equal(item(worse, "control").pending, null, "a stopped variant does not open a new trade");

  const fifty = Array.from({ length: 50 }, (_, i) => trade(i % 2 ? 0.1 : -0.1, i));
  const maxed = scan(stateWith("control", fifty), mkMarket({ q }), NOW);
  assert.equal(item(maxed, "control").finishReason, "max-trades");
  assert.equal(item(maxed, "control").pending, null);
  const summary = summarizeShadowPortfolios(maxed, new Map(), NOW);
  const control = summary.items.find((row) => row.id === "control");
  assert.equal(control.evaluation.finished, true);
  assert.equal(control.evaluation.verdict, "onbeslist");
  assert.equal(control.evaluation.finishReason, "max-trades");

  const old = normalizeShadowPortfolios();
  old.since = NOW - 31 * DAY;
  const expired = scan(old, mkMarket({ regime: "risk-off", candidates: [] }), NOW);
  assert.equal(item(expired, "control").finishReason, "max-days");
  assert.ok(item(expired, "early").finishedAt);
});

test("volatility stop and trailing stop alter only their own exit rules", () => {
  const q0 = quote(99.9, 100, NOW);
  let open = scan(null, mkMarket({ regime: "neutral", q: q0, cand: candidate({ quote: q0 }) }), NOW);
  const q1 = quote(100.1, 100.2, NOW + MIN);
  open = scan(open, mkMarket({ regime: "neutral", q: q1, cand: candidate({ quote: q1 }) }), NOW + MIN);
  const atr = item(open, "atr-stop").position, trailing = item(open, "trailing-stop").position, control = item(open, "control").position;
  assert.ok(atr && trailing && control);
  assert.ok(atr.stop < control.stop, "the volatility stop is wider than the fixed 0.9% stop");
  assert.ok(Math.abs(trailing.stop - control.stop) < 1e-9, "the trailing variant starts with the same stop");

  const upQuote = quote(102, 102.1, NOW + 2 * MIN);
  const raised = scan(structuredClone(open), mkMarket({ regime: "neutral", q: upQuote, cand: candidate({ quote: upQuote }) }), NOW + 2 * MIN);
  const raisedTrailing = item(raised, "trailing-stop").position;
  assert.ok(raisedTrailing.highWater >= 102);
  assert.ok(raisedTrailing.stop > trailing.stop, "the trailing stop moves up under the highest bid");
  assert.ok(Math.abs(raisedTrailing.stop - 102 * (1 - 0.008)) < 1e-9);
  assert.ok(Math.abs(item(raised, "control").position.stop - control.stop) < 1e-9, "other variants keep their stop");

  const drop = quote(100.5, 100.6, NOW + 3 * MIN);
  const stopped = scan(raised, mkMarket({ regime: "neutral", q: drop, cand: candidate({ quote: drop }) }), NOW + 3 * MIN);
  assert.equal(item(stopped, "trailing-stop").position, null, "the raised stop closes the trailing trade while it is still profitable");
  assert.equal(item(stopped, "trailing-stop").trades[0].reason, "stop");
  assert.ok(item(stopped, "control").position, "the control remains open above its lower stop");

  const noAtr = scan(null, mkMarket({ regime: "neutral", q: q0, cand: candidate({ quote: q0 }), tracked: defaultTracked({ candles: [] }) }), NOW);
  assert.equal(item(noAtr, "atr-stop").pending, null, "the ATR variant waits when ATR cannot be measured");
  assert.ok(item(noAtr, "control").pending);
});

test("trend-hold postpones only the trend-break exit for 15 minutes", () => {
  const q0 = quote(99.9, 100, NOW);
  let open = scan(null, mkMarket({ regime: "neutral", q: q0, cand: candidate({ quote: q0 }) }), NOW);
  const q1 = quote(100.1, 100.2, NOW + MIN);
  open = scan(open, mkMarket({ regime: "neutral", q: q1, cand: candidate({ quote: q1 }) }), NOW + MIN);
  assert.ok(item(open, "control").position && item(open, "trend-hold").position);
  const brokenTech = { ...technical, fiveMinute: { ...frame, bullish: false } };
  const tracked = defaultTracked({ technical: brokenTech });

  const q2 = quote(100.5, 100.6, NOW + 2 * MIN);
  const early = scan(structuredClone(open), mkMarket({ regime: "neutral", q: q2, cand: candidate({ quote: q2 }), tracked }), NOW + 2 * MIN);
  assert.equal(item(early, "control").position, null, "the control closes on the trend break");
  assert.equal(item(early, "control").trades[0].reason, "trend-break");
  assert.ok(item(early, "trend-hold").position, "trend-hold keeps the position during its first 15 minutes");

  const qStop = quote(98, 98.1, NOW + 3 * MIN);
  const stopped = scan(structuredClone(open), mkMarket({ regime: "neutral", q: qStop, cand: candidate({ quote: qStop }), tracked }), NOW + 3 * MIN);
  assert.equal(item(stopped, "trend-hold").position, null, "the hard stop still acts immediately");
  assert.equal(item(stopped, "trend-hold").trades[0].reason, "stop");

  const laterAt = NOW + 16 * MIN, q3 = quote(100.5, 100.6, laterAt);
  const later = scan(structuredClone(open), mkMarket({ regime: "neutral", q: q3, cand: candidate({ quote: q3 }), tracked }), laterAt);
  assert.equal(item(later, "trend-hold").position, null, "after 15 minutes a trend break closes the position");
  assert.equal(item(later, "trend-hold").trades[0].reason, "trend-break");
  const summary = summarizeShadowPortfolios(later, new Map(), laterAt);
  assert.equal(summary.items.find((row) => row.id === "trend-hold").trendBreakMinHoldMin, 15);
});

test("relaxed entry variants each drop one filter on the full candidate pool and still fill after confirmation", () => {
  const run = (tech, lastVolume = 40) => {
    const q = quote(100.6, 100.8, NOW);
    const pool = candidate({ quote: q, technical: tech, confirmed: false, baselineConfirmed: false, entryRule: waitRule });
    const tracked = defaultTracked({ technical: tech, candles: breakoutCandles(lastVolume) });
    return scan(null, mkMarket({ regime: "neutral", q, candidates: [], candidatePool: [pool], tracked }), NOW);
  };
  const ids = ["no-slow-trend", "no-hour-filter", "low-volume"];
  const pendingOf = (state) => ids.filter((id) => item(state, id).pending?.symbol === "SOL");

  const slowOff = variantTechnical({ aligned: false, fourHour: weakFrame, oneDay: weakFrame });
  const slowState = run(slowOff);
  assert.deepEqual(pendingOf(slowState), ["no-slow-trend"], "only the variant without the 4h/1d filter enters");
  assert.equal(item(slowState, "control").pending, null, "the official controls do not enter");
  assert.equal(item(slowState, "early").pending, null);

  const hourOff = variantTechnical({ aligned: false, oneHour: weakFrame });
  const hourState = run(hourOff);
  assert.deepEqual(pendingOf(hourState), ["no-hour-filter"], "only the variant without the 1h filter enters");
  assert.equal(item(hourState, "control").pending, null);

  const lowVolumeTech = variantTechnical({ volumeConfirmed: false,
    fiveMinute: { ...strongFrame, volumeRatio: 1.2 }, fifteenMinute: { ...strongFrame, volumeRatio: 1.2 } });
  const lowState = run(lowVolumeTech, 24);
  assert.deepEqual(pendingOf(lowState), ["low-volume"], "only the lower-volume variant enters at 1.2× average");
  assert.equal(item(lowState, "control").pending, null);

  const belowOne = variantTechnical({ volumeConfirmed: false,
    fiveMinute: { ...strongFrame, volumeRatio: 0.9 }, fifteenMinute: { ...strongFrame, volumeRatio: 0.9 } });
  const tooLow = run(belowOne, 18);
  assert.equal(item(tooLow, "low-volume").pending, null, "even the relaxed volume variant still needs 1.0× average");

  const q1 = quote(100.7, 100.9, NOW + MIN);
  const fillMarket = mkMarket({ regime: "neutral", q: q1, candidates: [],
    candidatePool: [candidate({ quote: q1, technical: lowVolumeTech, confirmed: false, baselineConfirmed: false, entryRule: waitRule })],
    tracked: defaultTracked({ technical: lowVolumeTech, candles: breakoutCandles(24) }) });
  const filled = scan(lowState, fillMarket, NOW + MIN);
  assert.equal(item(filled, "low-volume").position?.symbol, "SOL", "the relaxed entry still fills through the normal buy zone");
});

test("the paperbot makes the same decision with or without the shadow portfolios field", () => {
  const base = { ...initialLedger(), startedAt: NOW - 1000, endsAt: NOW + DAY,
    cadence: { ready: true, lastAt: NOW, streak: 12, checks: 12, daily: {} } };
  const marketData = mkMarket({ q: quote(99.9, 100, NOW) });
  const without = advancePaperTrial(base, marketData, NOW);
  const shadow = scan(null, marketData, NOW);
  const withShadow = advancePaperTrial({ ...base, shadowPortfolios: shadow }, marketData, NOW);
  assert.deepEqual(withShadow.events, without.events);
  assert.deepEqual(withShadow.pending, without.pending);
  assert.deepEqual(withShadow.position, without.position);
  assert.equal(withShadow.cash, without.cash);
  assert.ok(withShadow.shadowPortfolios);
});
