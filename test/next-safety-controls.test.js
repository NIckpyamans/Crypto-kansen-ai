import test from "node:test";
import assert from "node:assert/strict";
import { watchdogActionConfig, planWatchdogActions, runWatchdogActions } from "../lib/watchdog-actions.js";
import { watchdogCheck } from "../lib/independent-watchdog.js";
import { assessDataTrust, trustForMarket, applyDataTrustToAdvice, dataTrustBlockers } from "../lib/data-trust.js";
import { crossCheckSymbol } from "../lib/market-crosscheck.js";
import { stressTestPosition } from "../lib/stress-test.js";
import { volatilityConfig, atrPctFromCandles, volatilityState, updateVolatilityBrake, summarizeVolatilityBrake } from "../lib/volatility-brake.js";
import { buildLimitEntryIntent, placeLimitEntry, settlePendingLimitEntry, limitEntrySummary } from "../lib/live-limit-entry.js";

const NOW = Date.parse("2026-12-22T11:00:00Z");
const ENV = { WATCHDOG_ACTIONS: "1", WATCHDOG_EXIT_AFTER_MIN: "30" };
const response = (data, ok = true, status = 200) => ({ ok, status, json: async () => data });
const liveState = (overrides = {}) => ({
  tradingMode: "live", cadence: { lastAt: NOW - 60000, ready: true, streak: 12 },
  ...overrides,
  live: {
    audit: [], trades: [], blocked: null,
    position: { symbol: "BTC", market: "BTC-EUR", units: 0.001, entry: 10000, stop: 9910, openedAt: NOW - 3600000 },
    stopOrder: { orderId: "st1", market: "BTC-EUR", symbol: "BTC", amount: 0.001, triggerPrice: 9910 },
    ...(overrides.live || {})
  }
});

test("watchdog actions stay off by default and wait for the explicit switch", () => {
  assert.equal(watchdogActionConfig({}).enabled, false);
  assert.equal(watchdogActionConfig(ENV).enabled, true);
  assert.equal(watchdogActionConfig(ENV).exitAfterMs, 30 * 60000);
  const state = liveState({ live: { stopOrder: undefined } });
  assert.deepEqual(planWatchdogActions(state, { env: {}, now: NOW }), []);
  const planned = planWatchdogActions(state, { env: ENV, now: NOW });
  assert.equal(planned.length, 1);
  assert.equal(planned[0].type, "place_stop");
  const note = watchdogCheck(state, NOW, { actionsEnabled: true });
  assert.equal(note.actionsEnabled, true);
  assert.match(note.note, /herstelt veilig/);
});

test("watchdog places a missing stop, cancels an expired limit order and exits after a long planner outage", async () => {
  const state = liveState({ live: { stopOrder: undefined, audit: [], trades: [] } });
  let stopCalls = 0;
  const placed = await runWatchdogActions(state, { env: ENV, now: NOW, deps: {
    liveCaps: () => ({ recoveryPauseHours: 24 }),
    placeProtectiveStop: async ({ book }) => { stopCalls += 1; book.stopOrder = { orderId: "st-new", symbol: "BTC" }; return book.stopOrder; },
    cancelOrder: async () => { throw Error("not expected"); },
    emergencyExitLive: async () => ({ status: "not_expected" })
  } });
  assert.equal(placed.enabled, true);
  assert.equal(stopCalls, 1);
  assert.equal(placed.actions[0].status, "ok");
  assert.equal(state.live.stopOrder.orderId, "st-new");
  assert.ok(state.live.audit.some((entry) => entry.type === "watchdog-place_stop"));
  assert.equal(state.watchdogActions.length, 1);

  const limitState = liveState({ position: { symbol: "BTC" }, live: {
    position: null, stopOrder: undefined,
    pendingLimit: { orderId: "lim-1", market: "BTC-EUR", symbol: "BTC", price: 99, amountQuote: 10, expiresAt: NOW - 1000 }
  } });
  const canceled = await runWatchdogActions(limitState, { env: ENV, now: NOW, deps: {
    liveCaps: () => ({}),
    placeProtectiveStop: async () => { throw Error("not expected"); },
    cancelOrder: async ({ orderId, market }) => { assert.equal(orderId, "lim-1"); assert.equal(market, "BTC-EUR"); return { status: "canceled", filledAmount: 0 }; },
    emergencyExitLive: async () => ({ status: "not_expected" })
  } });
  assert.equal(canceled.actions[0].type, "cancel_pending_limit");
  assert.equal(canceled.actions[0].status, "ok");
  assert.equal(limitState.live.pendingLimit, undefined);
  assert.equal(limitState.live.limitEntry.uses, 1, "the cancelled trial counts as used");

  const oldState = liveState({ cadence: { lastAt: NOW - 40 * 60000, ready: true } });
  let exits = 0;
  const exited = await runWatchdogActions(oldState, { env: ENV, now: NOW, deps: {
    liveCaps: () => ({}),
    placeProtectiveStop: async () => { throw Error("not expected"); },
    cancelOrder: async () => { throw Error("not expected"); },
    emergencyExitLive: async () => { exits += 1; return { status: "ok" }; }
  } });
  assert.equal(exits, 1);
  assert.equal(exited.actions[0].type, "emergency_exit");
  assert.equal(exited.actions[0].status, "ok");
  assert.equal(planWatchdogActions(oldState, { env: { WATCHDOG_ACTIONS: "1", WATCHDOG_EXIT_AFTER_MIN: "0" }, now: NOW })
    .some((action) => action.type === "emergency_exit"), false, "zero disables the automatic exit");
});

test("data gate blocks stale or divergent prices and degrades only buy advice", () => {
  const quote = { bid: 100, ask: 100.1, timestamp: NOW - 20000 };
  const ok = assessDataTrust({ now: NOW, symbol: "BTC", quote,
    health: { tickersOk: true, orderBookOk: true, ok: true },
    externalCheck: { status: "consistent", source: "Kraken", differencePercent: 0.1 } });
  assert.equal(ok.status, "ok");
  assert.equal(dataTrustBlockers(ok).length, 0);

  const stale = assessDataTrust({ now: NOW, symbol: "BTC", quote: { ...quote, timestamp: NOW - 10 * 60000 } });
  assert.equal(stale.status, "block");
  assert.ok(dataTrustBlockers(stale).some((blocker) => blocker.code === "data_trust_quote"));

  const divergent = assessDataTrust({ now: NOW, symbol: "BTC", quote,
    health: { tickersOk: true, orderBookOk: true, ok: true },
    externalCheck: { status: "divergent", source: "Kraken", differencePercent: 3.1 } });
  assert.equal(divergent.status, "block");
  assert.match(divergent.summary, /Kraken/);

  const market = { quotes: { BTC: quote }, health: { entryReady: false, ok: false, tickersOk: true, failedCandles: 2 },
    tracked: { BTC: { externalCheck: { status: "unavailable", source: "Kraken" } } } };
  assert.equal(trustForMarket(market, "BTC", NOW).status, "block", "data issues plus a closed entry gate block");

  const advice = {
    verdict: "KOOP", side: "buy", symbol: "BTC", tone: "positive", headline: "koop", summary: "koop",
    advisor: { verdict: "KOOP", tone: "positive", headline: "koop", symbol: "BTC" },
    buyAdvices: [{ symbol: "BTC", side: "buy", advice: "KOOP", urgency: "nu", reason: "setup" }],
    sellAdvices: [{ symbol: "BTC", side: "sell", advice: "VERKOOP", urgency: "nu", reason: "stop" }]
  };
  const blocked = applyDataTrustToAdvice(advice, divergent, { symbol: "BTC" });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.advice.verdict, "GEBLOKKEERD");
  assert.equal(blocked.advice.buyAdvices[0].blocker.code, "data-trust");
  assert.equal(advice.verdict, "KOOP", "the original object stays untouched");
  const appliedAgain = applyDataTrustToAdvice(blocked.advice, divergent, { symbol: "BTC" });
  assert.equal(appliedAgain.blocked, true, "a second pass keeps the data-trust block visible");
  assert.equal(appliedAgain.advice.verdict, "GEBLOKKEERD");
  const sellAdvice = { ...structuredClone(advice), verdict: "VERKOOP", side: "sell", symbol: "BTC", advisor: { ...advice.advisor, verdict: "VERKOOP" } };
  const sellResult = applyDataTrustToAdvice(sellAdvice, divergent, { symbol: "BTC" });
  assert.equal(sellResult.advice.verdict, "VERKOOP", "a sell is never blocked by the data gate");
});

test("cross-check compares Bitvavo with Kraken public tickers without keys", async () => {
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    if (url.endsWith("/AssetPairs")) return response({ error: [], result: { "XXBTZEUR": { wsname: "XBT/EUR", status: "online", altname: "XBTEUR" } } });
    if (url.endsWith("/Ticker")) return response({ error: [], result: { "XXBTZEUR": { a: ["100.2"], b: ["100.0"] } } });
    throw Error("unexpected " + url);
  };
  const result = await crossCheckSymbol({ symbol: "BTC", quote: { bid: 100, ask: 100.2 }, fetcher, now: NOW });
  assert.equal(result.status, "consistent");
  assert.equal(result.source, "Kraken");
  assert.equal(calls.length, 2);
  assert.equal(calls.every((url) => url.startsWith("https://api.kraken.com/0/public/")), true);
});

test("stress test shows gap losses, stop benchmark, planner outage and doubled spread", () => {
  const position = { symbol: "BTC", units: 1, entry: 100, stop: 99, openedAt: NOW - 1000 };
  const quote = { bid: 100, ask: 100.5 };
  const plain = stressTestPosition({ position, quote, orderBook: { spreadPct: 0.5 }, now: NOW });
  assert.equal(plain.available, true);
  assert.equal(plain.plannedStopLossEur, 1.25);
  assert.equal(plain.scenarios.find((row) => row.key === "gap5").lossEur, 5.24);
  assert.equal(plain.scenarios.find((row) => row.key === "gap10").lossEur, 10.22);
  assert.equal(plain.scenarios.find((row) => row.key === "planner_outage").lossEur, 5.24, "without exchange stop the full gap counts");
  assert.ok(plain.scenarios.find((row) => row.key === "spread_x2").lossEur > 0);
  assert.equal(plain.worstLossEur, 10.22);
  const protectedPos = stressTestPosition({ position, quote, orderBook: { spreadPct: 0.5 }, live: true, stopOrder: { orderId: "st" }, now: NOW });
  assert.equal(protectedPos.scenarios.find((row) => row.key === "planner_outage").lossEur, 3.99);
  assert.equal(protectedPos.protectedByStop, true);
  const pending = stressTestPosition({ pending: { symbol: "ETH", allocation: 50, entry: 100, stop: 99 }, quote: { bid: 100, ask: 100.5 }, now: NOW });
  assert.equal(pending.available, true);
  assert.equal(pending.kind, "pending");
  assert.ok(pending.scenarios.find((row) => row.key === "gap5").lossEur > 2);
  assert.equal(stressTestPosition({ now: NOW }).available, false);
});

test("volatility brake measures spikes, records paper misses and scores avoided loss net of costs", () => {
  const candles = Array.from({ length: 31 }, (_, index) => {
    const big = index >= 17;
    return { timestamp: NOW - (31 - index) * 300000, open: 100, high: 100 + (big ? 0.5 : 0.05), low: 100 - (big ? 0.5 : 0.05), close: 100 };
  });
  const btcCandles = [{ timestamp: NOW - 600000, open: 100, high: 101, low: 99, close: 100 },
    { timestamp: NOW - 300000, open: 100, high: 104, low: 100, close: 103.5 }];
  assert.ok(atrPctFromCandles(candles, 14) > 0.5);
  const state = volatilityState({ candles, btcCandles });
  assert.equal(state.spike, true);
  assert.ok(state.reasons.some((reason) => reason.startsWith("atr_ratio")));
  assert.ok(state.reasons.some((reason) => reason.startsWith("btc_sprong")));
  assert.equal(volatilityConfig({ LIVE_VOLATILITY_BRAKE: "1" }).liveEnabled, true);
  assert.equal(volatilityState({ candles: [] }).spike, false, "missing data does not block");

  const paperState = { pending: { symbol: "ETH", publishedAt: NOW - 60000 }, position: null };
  const market = { tracked: { ETH: { candles }, BTC: { candles: btcCandles } }, quotes: { ETH: { ask: 100 } } };
  const first = updateVolatilityBrake(null, { market, state: paperState, now: NOW });
  assert.equal(first.volatilityBrake.checks, 1);
  assert.equal(first.volatilityBrake.spikes, 1);
  assert.equal(first.volatilityBrake.wouldBlocked, 1);
  assert.equal(first.volatilityBrake.items.length, 1);
  const again = updateVolatilityBrake(first.volatilityBrake, { market, state: paperState, now: NOW + 1000 });
  assert.equal(again.volatilityBrake.wouldBlocked, 1, "the same entry is recorded once");
  const laterMarket = { ...market, quotes: { ETH: { ask: 98 } } };
  const resolved = updateVolatilityBrake(again.volatilityBrake, { market: laterMarket, state: paperState, now: NOW + 4 * 3600000 + 2000 });
  assert.equal(resolved.volatilityBrake.resolved, 1);
  assert.equal(resolved.volatilityBrake.avoided, 1);
  assert.equal(resolved.volatilityBrake.items[0].verdict, "voorkomen");
  assert.ok(resolved.volatilityBrake.items[0].horizons["4h"] < 0);
  const summary = summarizeVolatilityBrake(resolved.volatilityBrake);
  assert.equal(summary.avoided, 1);
  assert.match(summary.note, /LIVE_VOLATILITY_BRAKE=1/);
});

test("limit entry trial records the missed move and saved spread when an order expires unfilled", async () => {
  const env = { LIVE_TRADING_ENABLED: "1", BITVAVO_API_KEY: "key", BITVAVO_API_SECRET: "secret", LIVE_LIMIT_ENTRY: "1" };
  const state = { tradingMode: "live", position: { symbol: "BTC", entry: 100 } };
  const book = { audit: [], trades: [] };
  const intent = buildLimitEntryIntent({ state, book, allocation: 25, entry: 100, env, now: NOW });
  assert.equal(intent.amountQuote, 10);
  const fetcher = async (url, init = {}) => {
    const method = init.method || "GET";
    if (method === "POST") return response({ orderId: "lim-2", status: "open" });
    if (method === "DELETE") return response({ orderId: "lim-2", status: "canceled" });
    return response({ orderId: "lim-2", status: "open", filledAmount: "0" });
  };
  await placeLimitEntry({ state, book, allocation: 25, entry: 100, env, fetcher, now: NOW });
  const expired = await settlePendingLimitEntry({ state, book, env, fetcher, now: NOW + 31 * 60000,
    quote: { bid: 101.4, ask: 101.5 }, log: () => {} });
  assert.equal(expired.result.reason, "limit_expired");
  const summary = limitEntrySummary(book, NOW + 31 * 60000);
  assert.equal(summary.stats.trials, 1);
  assert.equal(summary.stats.unfilled, 1);
  assert.ok(summary.stats.avgMissedMovePct > 1);
  assert.ok(summary.stats.avgSavedPct > 1);
  assert.equal(summary.items[0].referenceAsk, 101.5);
  assert.ok(summary.items[0].savedFeePct < 0, "maker fee is 0.10% cheaper than taker");
  assert.match(summary.stats.decisionNote, /te weinig gevallen/);
});
