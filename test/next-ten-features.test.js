import test from "node:test";
import assert from "node:assert/strict";
import { ruleFingerprint, buildRuleSnapshot, updateRuleVersions, summarizeRuleVersions, RULE_VERSION_ID } from "../lib/rule-versions.js";
import { updateContextScoreboard, summarizeContextScoreboard, CONTEXT_HORIZON_MS } from "../lib/context-scoreboard.js";
import { botWeightFromTrack } from "../lib/weighted-consensus.js";
import { assessAdviceFreshness, freshnessFor, ADVICE_HALF_LIFE_MS } from "../lib/advice-freshness.js";
import { roundTripCostModel, breakEvenMovePct } from "../lib/depth-cost-model.js";
import { createShadowExchange, runShadowFaultScenarios } from "../lib/shadow-exchange.js";
import { buildExecutionReport, applyExecutionBrake, EXECUTION_MIN_SAMPLE } from "../lib/live-execution-report.js";
import { watchdogCheck } from "../lib/independent-watchdog.js";
import { buildLimitEntryIntent, placeLimitEntry, settlePendingLimitEntry, limitEntrySummary } from "../lib/live-limit-entry.js";
import { normalizeAlertPreferences, routeAlert, isQuietTime, sortByPriority, updateAlertPreferences } from "../lib/alert-preferences.js";
import { cronAlertItems } from "../lib/alert-delivery.js";
import { liveLogFixture, LIVE_LOG_T0 as T0 } from "./live-log-fixture.js";

const NOW = Date.parse("2026-12-22T11:00:00Z");
const ENV = { LIVE_TRADING_ENABLED: "1", BITVAVO_API_KEY: "key", BITVAVO_API_SECRET: "secret", LIVE_LIMIT_ENTRY: "1" };
const response = (data, ok = true, status = 200) => ({ ok, status, json: async () => data });

test("rule versions are pinned once and a change in rules is reported as drift", () => {
  const first = updateRuleVersions(null, NOW);
  assert.equal(first.changed, true);
  assert.equal(first.ruleVersions.current.id, RULE_VERSION_ID);
  assert.equal(first.ruleVersions.current.locked, true);
  assert.equal(first.ruleVersions.current.variants.length, buildRuleSnapshot().variants.length);
  const again = updateRuleVersions(first.ruleVersions, NOW + 1000);
  assert.equal(again.changed, false, "unchanged rules keep the same sealed version");
  const summary = summarizeRuleVersions(first.ruleVersions, NOW + 86400000);
  assert.equal(summary.locked, true);
  assert.equal(summary.changedSincePinned, false);
  assert.equal(summary.ageDays, 1);
  const tampered = structuredClone(first.ruleVersions);
  tampered.current.fingerprint = "old00000";
  const drift = summarizeRuleVersions(tampered, NOW);
  assert.equal(drift.changedSincePinned, true);
  assert.match(drift.note, /wijken af/);
  const next = updateRuleVersions(tampered, NOW + 5000);
  assert.equal(next.changed, true);
  assert.equal(next.ruleVersions.history.length, 1, "the replaced version stays in history");
  assert.notEqual("a", ruleFingerprint("b"));
});

test("advice quality per context records on the 4h horizon and scores net of 0.5% costs", () => {
  const advice = { advisor: { verdict: "KOOP", symbol: "BTC", score: 70 } };
  const quotes = new Map([["BTC", { bid: 100, ask: 100.2 }]]);
  const first = updateContextScoreboard(null, { advice, regime: "risk-on", quotes, now: NOW });
  assert.equal(first.added, 1);
  assert.equal(first.scoreboard.pending.length, 1);
  const early = updateContextScoreboard(first.scoreboard, { advice: null, regime: "risk-on", quotes, now: NOW + 1000 });
  assert.equal(early.resolved, 0);
  const repeat = updateContextScoreboard(early.scoreboard, { advice, regime: "risk-on", quotes, now: NOW + 1000 });
  assert.equal(repeat.added, 0, "the same advice is not recorded twice in four hours");
  assert.equal(repeat.scoreboard.pending.length, 1);
  const higher = new Map([["BTC", { bid: 102, ask: 102.2 }]]);
  const done = updateContextScoreboard(first.scoreboard, { advice: null, regime: "risk-on", quotes: higher, now: NOW + CONTEXT_HORIZON_MS + 1 });
  assert.equal(done.resolved, 1);
  assert.equal(done.scoreboard.pending.length, 0);
  const summary = summarizeContextScoreboard(done.scoreboard, { now: NOW + CONTEXT_HORIZON_MS + 2 });
  const row = summary.rows.find((item) => item.key === "advice|risk-on|KOOP");
  assert.equal(row.n, 1);
  assert.equal(row.hitRatePct, 100);
  assert.ok(Math.abs(row.avgNetPct - 1.5) < 0.05, "about +2% move minus 0.5% costs");
});

test("fair track record damps a proven edge that only exists in one market regime", () => {
  const base = { agentId: "scout", horizons: { "4h": { all: { n: 40, hitRate: 62, calibration: { label: "boven-kans", lower: 70 } } } } };
  assert.equal(botWeightFromTrack(base).weight, 1.8);
  const narrow = structuredClone(base);
  narrow.horizons["4h"].regimes = {
    RISK_ON: { n: 30, calibration: { label: "boven-kans", lower: 70 } },
    RISK_OFF: { n: 10, calibration: { label: "onder-kans", lower: 30 } }
  };
  const damped = botWeightFromTrack(narrow);
  assert.equal(damped.stability, "smal");
  assert.ok(damped.weight < 1.8 && damped.weight > 1);
  assert.equal(damped.proven, true);
  const broad = structuredClone(base);
  broad.horizons["4h"].regimes = {
    RISK_ON: { n: 20, calibration: { label: "boven-kans", lower: 70 } },
    RISK_OFF: { n: 20, calibration: { label: "boven-kans", lower: 65 } }
  };
  assert.equal(botWeightFromTrack(broad).stability, "breed");
  assert.equal(botWeightFromTrack(broad).weight, 1.8, "broad proof is not damped");
});

test("advice freshness decays with a 90 minute half-life and expired levels have zero residual value", () => {
  const fresh = freshnessFor(NOW, NOW);
  assert.equal(fresh.state, "vers");
  assert.equal(fresh.residualPct, 100);
  const half = freshnessFor(NOW, NOW + ADVICE_HALF_LIFE_MS);
  assert.equal(half.residualPct, 50);
  const expired = freshnessFor(NOW, NOW + 4 * 3600000, { expiresAt: NOW + 3600000 });
  assert.equal(expired.expired, true);
  assert.equal(expired.state, "verlopen");
  const advice = {
    advisor: { verdict: "KOOP", symbol: "BTC", at: new Date(NOW).toISOString(), score: 70 },
    buy: [{ side: "buy", advice: "KOOP", symbol: "BTC", at: new Date(NOW).toISOString(), levels: { entry: 100, stop: 99, target: 105, expiresAt: NOW + 3600000 } }],
    sell: []
  };
  const live = assessAdviceFreshness(advice, { quotes: new Map([["BTC", { bid: 102 }]]), now: NOW });
  assert.ok(live.bestResidualPct > 50);
  assert.equal(live.items.find((row) => row.scope === "koop").state, "open");
  const gone = assessAdviceFreshness(advice, { quotes: new Map([["BTC", { bid: 98.5 }]]), now: NOW + 60000 });
  assert.equal(gone.items.find((row) => row.scope === "koop").state, "ongeldig");
  assert.equal(gone.bestResidualPct, 0);
});

test("depth cost model includes walking the book and fees on both sides", () => {
  const book = { bids: [[99.9, 1], [99.5, 5]], asks: [[100.1, 0.1], [100.5, 5]] };
  const model = roundTripCostModel({ book, amountQuote: 20, maxSlippage: 100, targetPercent: 0.05 });
  assert.equal(model.available, true);
  assert.ok(model.entrySlippagePct > 0, "the order walks past the first ask level");
  assert.ok(model.fees > 0);
  assert.ok(model.totalCost > 0);
  assert.ok(breakEvenMovePct({ book, amountQuote: 20 }) > 0.2);
  const empty = roundTripCostModel({ book: null, amountQuote: 20 });
  assert.equal(empty.available, false);
});

test("shadow exchange injects faults without ever overspending", async () => {
  const scenarios = await runShadowFaultScenarios();
  assert.equal(scenarios.passed, true);
  assert.equal(scenarios.total, 7);
  const shadow = createShadowExchange({ faults: ["partial_fill"], balances: { EUR: 10, BTC: 0 }, prices: { "BTC-EUR": 60000 } });
  const sent = await shadow.fetcher("https://shadow.local/v2/order", { method: "POST", body: JSON.stringify({ market: "BTC-EUR", side: "buy", orderType: "market", amountQuote: "5" }) });
  const order = await sent.json();
  assert.equal(order.status, "partiallyFilled");
  assert.ok(shadow.state.balances.EUR >= 0 && shadow.state.balances.BTC >= 0);
  assert.equal(shadow.state.calls.every((call) => call.path === "/v2/order"), true);
});

test("live-versus-paper report brakes live trading when matched trades underperform", () => {
  const state = liveLogFixture();
  state.tradingMode = "live";
  state.live.trades = [];
  state.events = [];
  for (let index = 0; index < EXECUTION_MIN_SAMPLE; index += 1) {
    const at = T0 - (index + 1) * 600000;
    state.events.push({ type: "opened", symbol: "BTC", at: at - 60000, price: 100000, units: 0.0001 });
    state.events.push({ type: "closed", symbol: "BTC", at, price: 100000, net: 0.4, reason: "target" });
    state.live.trades.push({ symbol: "BTC", buyOrderId: `b${index}`, sellOrderId: `s${index}`, spentEur: 10, proceedsEur: 9.8, pnlEur: -0.2, at });
  }
  const report = buildExecutionReport(state, T0);
  assert.equal(report.matched, 5);
  assert.equal(report.brake.active, true);
  assert.equal(report.brake.reasons[0].code, "live_underperforms_paper");
  const braked = applyExecutionBrake(state, T0);
  assert.equal(braked.brake.applied, true);
  assert.equal(state.tradingMode, "paper");
  assert.equal(state.live.blocked.reason, "live_underperforms_paper");
});

test("watchdog flags a stale planner and an open live position without a stop order", () => {
  const healthy = { cadence: { lastAt: NOW - 60000, ready: true, streak: 12 }, lastCheck: { ok: true }, tradingMode: "paper", events: [] };
  assert.equal(watchdogCheck(healthy, NOW).status, "ok");
  const stale = { ...healthy, cadence: { lastAt: NOW - 30 * 60000, ready: true }, lastCheck: { ok: true } };
  const alert = watchdogCheck(stale, NOW);
  assert.equal(alert.status, "alert");
  assert.match(alert.summary, /planneroproep/);
  const open = { ...healthy, tradingMode: "live", live: { position: { symbol: "BTC", entry: 100, stop: 99 } } };
  const missing = watchdogCheck(open, NOW);
  assert.equal(missing.status, "alert");
  assert.equal(missing.checks.find((check) => check.name === "live_stop_order").status, "alert");
});

test("limit entry trial places a capped resting order, expires safely and hands fills to the normal path", async () => {
  const state = { tradingMode: "live", position: { symbol: "BTC", entry: 100 } };
  const book = { audit: [], trades: [] };
  const intent = buildLimitEntryIntent({ state, book, allocation: 25, entry: 100, env: ENV, now: NOW });
  assert.equal(intent.amountQuote, 10, "capped at the small trial maximum");
  assert.ok(intent.price < 100 && intent.price > 99);
  const calls = [];
  let mode = "open";
  const fetcher = async (url, init = {}) => {
    const method = init.method || "GET";
    calls.push({ method, url });
    if (method === "POST") return response({ orderId: "lim-1", status: "open" });
    if (method === "DELETE") return response({ orderId: "lim-1", status: "canceled" });
    if (mode === "fill") return response({ orderId: "lim-1", status: "filled", filledAmount: "0.1", filledAmountQuote: "10", averagePrice: "100" });
    return response({ orderId: "lim-1", status: "open", filledAmount: "0" });
  };
  const log = (entry) => { book.audit = [...(book.audit || []), entry]; };
  const placed = await placeLimitEntry({ state, book, allocation: 25, entry: 100, env: ENV, fetcher, now: NOW, log });
  assert.equal(placed.placed, true);
  assert.equal(book.pendingLimit.orderId, "lim-1");
  assert.equal(book.audit.some((entry) => entry.type === "live-limit-placed"), true);
  const still = await settlePendingLimitEntry({ state, book, env: ENV, fetcher, now: NOW + 1000, log });
  assert.equal(still.result.status, "limit_pending");
  let abortReason = null;
  const expired = await settlePendingLimitEntry({ state, book, env: ENV, fetcher, now: NOW + 31 * 60000, log, onAbort: (reason) => { abortReason = reason; } });
  assert.equal(expired.result.reason, "limit_expired");
  assert.equal(abortReason, "limit_expired");
  assert.equal(book.pendingLimit, undefined);
  assert.equal(calls.some((call) => call.method === "DELETE"), true);
  assert.equal(limitEntrySummary(book, NOW).uses, 1, "an expired trial counts as the one trial");
  const state2 = { tradingMode: "live", position: { symbol: "BTC", entry: 100 } };
  const book2 = { audit: [], trades: [] };
  await placeLimitEntry({ state: state2, book: book2, allocation: 25, entry: 100, env: ENV, fetcher, now: NOW });
  mode = "fill";
  let stopPlaced = false;
  const filled = await settlePendingLimitEntry({ state: state2, book: book2, env: ENV, fetcher, now: NOW + 5000,
    onFilled: () => ({ position: { symbol: "BTC", units: 0.1 }, book: book2 }),
    onPlaceStop: async () => { stopPlaced = true; return true; } });
  assert.equal(filled.result.limitFilled, true);
  assert.equal(stopPlaced, true, "a filled trial gets the normal protective stop");
});

test("alert priority, quiet mode and preferences decide which alerts are sent", () => {
  const prefs = normalizeAlertPreferences({ quietEnabled: true, quietUrgentOnly: true });
  const quietAt = Date.parse("2026-12-22T22:30:00Z") <= Date.parse("2026-12-22T22:30:00Z") ? Date.parse("2026-12-22T22:30:00Z") : Date.now();
  assert.equal(isQuietTime(prefs, quietAt), true, "23:30 in Amsterdam is quiet time");
  assert.equal(routeAlert({ kind: "strong_advice", at: quietAt }, prefs).deliver, false);
  assert.equal(routeAlert({ kind: "exit_alert", at: quietAt }, prefs).deliver, true);
  assert.equal(routeAlert({ kind: "exit_alert", at: NOW }, prefs).deliver, true, "11:00 UTC is outside quiet hours");
  const muted = updateAlertPreferences(prefs, { mutedKinds: ["scout_chance"] }).preferences;
  assert.equal(routeAlert({ kind: "scout_chance", at: NOW }, muted).deliver, false);
  const sorted = sortByPriority([{ kind: "scout_chance", at: 2 }, { kind: "exit_alert", at: 1 }, { kind: "strong_advice", at: 3 }]);
  assert.deepEqual(sorted.map((item) => item.kind), ["exit_alert", "strong_advice", "scout_chance"]);
  const state = { cadence: { lastAt: quietAt - 30 * 60000 }, tradingMode: "paper" };
  const held = cronAlertItems(state, { now: quietAt, preferences: prefs });
  assert.equal(held.items.length, 0, "priority-2 planner alert waits during quiet hours");
  const daytime = Date.parse("2026-12-22T11:00:00Z");
  const sent = cronAlertItems({ cadence: { lastAt: daytime - 30 * 60000 } }, { now: daytime, preferences: prefs });
  assert.equal(sent.items.length, 1);
  assert.equal(sent.items[0].kind, "planner_stale");
});
