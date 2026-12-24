import test from "node:test";
import assert from "node:assert/strict";
import { runExecutionPreflight } from "../lib/execution-preflight.js";
import { initialLedger } from "../lib/paper.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const DAY = 86400000;
const HOUR = 3600000;
const response = (body) => ({ ok: true, status: 200, json: async () => body });
const dailyCandles = () => Array.from({ length: 9 }, (_, i) => [NOW - 8 * DAY + i * DAY, "100", "101", "99", "101", "10"]);
const readyState = () => ({ ...initialLedger(), tradingMode: "paper", startedAt: NOW - 8 * DAY,
  events: Array.from({ length: 30 }, (_, i) => ({ type: "closed", at: NOW - 8 * DAY + i * 6 * HOUR, symbol: "SOL", net: 0.1 + i * 0.01 })),
  realized: 7.35, wins: 30, losses: 0,
  cadence: { ready: true, streak: 8, lastAt: NOW }, lastCheck: { ok: true, entryReady: true, checkedAt: NOW } });

function fakeBitvavo(url, options = {}) {
  assert.equal(options.method, "GET", "preflight must never send a non-GET request");
  if (url.endsWith("/markets")) return response([{ market: "SOL-EUR", status: "trading", minOrderInQuoteAsset: "1", minOrderInBaseAsset: "0.01" }]);
  if (url.includes("/ticker/book?market=SOL-EUR")) return response({ bid: "100", ask: "100.2" });
  if (url.includes("/candles?interval=1d")) return response(dailyCandles());
  if (url.includes("/SOL-EUR/book?depth=25")) return response({ bids: [["99.9", "1000"]], asks: [["100.2", "1000"]] });
  if (url.endsWith("/time")) return response({ time: NOW - 250 });
  if (url.endsWith("/balance")) return response([{ symbol: "EUR", available: "5", inOrder: "0" }]);
  if (url.endsWith("/ordersOpen")) return response([]);
  throw Error(`unexpected_url:${url}`);
}

test("preflight works without keys, uses only GET requests and never places an order", async () => {
  const seen = [];
  const result = await runExecutionPreflight({ state: readyState(), symbol: "SOL", env: {}, now: NOW, storageConfigured: true,
    fetcher: async (url, options) => { seen.push({ url, method: options?.method }); return fakeBitvavo(url, options); } });
  assert.equal(result.readOnly, true);
  assert.equal(result.ordersPlaced, 0);
  assert.equal(result.paper.ready, true);
  assert.ok(result.paper.checks.every((check) => check.ok));
  assert.equal(result.realExecution.ready, false);
  assert.equal(result.realExecution.enabled, false);
  assert.ok(result.realExecution.blockers.some((blocker) => blocker.code === "master_switch_off"));
  assert.ok(result.realExecution.blockers.some((blocker) => blocker.code === "credentials_missing"));
  assert.ok(result.realExecution.checks.some((check) => check.code === "credentials" && !check.ok));
  assert.ok(result.realExecution.market && result.realExecution.market.minOrderQuote === 1);
  assert.equal(result.realExecution.clock.skewMs, 250);
  assert.ok(result.realExecution.riskPreview);
  assert.equal(result.realExecution.riskPreview.ok, true);
  assert.ok(result.realExecution.deadMan);
  assert.equal(result.realExecution.deadMan.plannerStale, false);
  assert.ok(Array.isArray(result.realExecution.riskPreview.warnings));
  assert.ok(seen.length >= 3 && seen.every((call) => call.method === "GET"));
  assert.equal(seen.some((call) => call.url.includes("/order")), false);
});

test("preflight lists missing paper readiness and reads the account only when credentials exist", async () => {
  const seen = [];
  const result = await runExecutionPreflight({ state: initialLedger(), symbol: "SOL", env: { BITVAVO_API_KEY: "k", BITVAVO_API_SECRET: "s" },
    now: NOW, storageConfigured: false,
    fetcher: async (url, options) => { seen.push({ url, method: options?.method }); return fakeBitvavo(url, options); } });
  assert.equal(result.paper.ready, false);
  assert.ok(result.paper.blockers.some((blocker) => blocker.code === "storage"));
  assert.ok(result.paper.blockers.some((blocker) => blocker.code === "cadence"));
  assert.ok(result.paper.blockers.some((blocker) => blocker.code === "marketData"));
  assert.ok(seen.some((call) => call.url.endsWith("/balance")), "account read happens with credentials");
  assert.ok(seen.every((call) => call.method === "GET"));
  assert.equal(result.ordersPlaced, 0);
});

test("preflight reports a ready account and blocks too-small live orders or a skewed clock", async () => {
  const env = { LIVE_TRADING_ENABLED: "1", BITVAVO_API_KEY: "k", BITVAVO_API_SECRET: "s", LIVE_MAX_ORDER_EUR: "5" };
  const ready = await runExecutionPreflight({ state: readyState(), symbol: "SOL", env, now: NOW, storageConfigured: true, fetcher: fakeBitvavo });
  assert.equal(ready.realExecution.ready, true, JSON.stringify(ready.realExecution.blockers));
  assert.deepEqual(ready.realExecution.blockers, []);
  assert.ok(ready.realExecution.checks.every((check) => check.ok));
  assert.equal(ready.realExecution.preflight.eurAvailable, 5);
  assert.equal(ready.realExecution.preflight.openOrders, 0);
  assert.equal(ready.realExecution.fees.takerRate, 0.0025);
  assert.equal(ready.realExecution.fees.makerRate, 0.0015);
  assert.ok(ready.realExecution.checks.some((check) => check.code === "profitEvidence" && check.ok));
  assert.ok(ready.realExecution.checks.some((check) => check.code === "fees" && check.ok));
  assert.ok(ready.realExecution.checks.some((check) => check.code === "spread" && check.ok));

  const uncapped = await runExecutionPreflight({ state: readyState(), symbol: "SOL",
    env: { LIVE_TRADING_ENABLED: "1", BITVAVO_API_KEY: "k", BITVAVO_API_SECRET: "s" },
    now: NOW, storageConfigured: true, fetcher: fakeBitvavo });
  assert.equal(uncapped.realExecution.ready, true, JSON.stringify(uncapped.realExecution.blockers));
  assert.equal(uncapped.realExecution.caps.maxOrderEur, 25);
  assert.equal(uncapped.realExecution.fees.maxOrderFeeEur, 0.0625);
  assert.ok(uncapped.realExecution.checks.some((check) => check.code === "fees" && /maximum/.test(check.detail)));

  const smallCap = await runExecutionPreflight({ state: readyState(), symbol: "SOL", env: { ...env, LIVE_MAX_ORDER_EUR: "0.5" },
    now: NOW, storageConfigured: true, fetcher: fakeBitvavo });
  assert.equal(smallCap.realExecution.ready, false);
  assert.ok(smallCap.realExecution.blockers.some((blocker) => blocker.code === "order_below_minimum"));
  assert.ok(smallCap.realExecution.checks.some((check) => check.code === "minOrder" && !check.ok));

  const skewed = await runExecutionPreflight({ state: readyState(), symbol: "SOL", env, now: NOW, storageConfigured: true,
    fetcher: async (url, options) => url.endsWith("/time") ? response({ time: NOW - 60000 }) : fakeBitvavo(url, options) });
  assert.equal(skewed.realExecution.ready, false);
  assert.ok(skewed.realExecution.blockers.some((blocker) => blocker.code === "clock_skew"));

  const holding = await runExecutionPreflight({ state: readyState(), symbol: "SOL", env, now: NOW, storageConfigured: true,
    fetcher: async (url, options) => url.endsWith("/balance") ? response([{ symbol: "EUR", available: "5", inOrder: "0" }, { symbol: "SOL", available: "0.1", inOrder: "0" }]) : fakeBitvavo(url, options) });
  assert.equal(holding.realExecution.ready, false);
  assert.ok(holding.realExecution.blockers.some((blocker) => blocker.code === "existing_balance"));

  const noEvidence = await runExecutionPreflight({ state: { ...readyState(), events: [] }, symbol: "SOL", env, now: NOW, storageConfigured: true, fetcher: fakeBitvavo });
  assert.equal(noEvidence.realExecution.ready, false);
  assert.ok(noEvidence.realExecution.blockers.some((blocker) => blocker.code === "profit_evidence_missing"));

  const wide = await runExecutionPreflight({ state: readyState(), symbol: "SOL", env, now: NOW, storageConfigured: true,
    fetcher: async (url, options) => url.includes("/ticker/book?market=SOL-EUR") ? response({ bid: "100", ask: "101" }) : fakeBitvavo(url, options) });
  assert.equal(wide.realExecution.ready, false);
  assert.ok(wide.realExecution.blockers.some((blocker) => blocker.code === "spread_too_wide"));
  assert.ok(wide.realExecution.checks.some((check) => check.code === "spread" && !check.ok));
});

test("preflight shows the risk preview and blocks an oversized stop risk or a stale planner when live is enabled", async () => {
  const env = { LIVE_TRADING_ENABLED: "1", BITVAVO_API_KEY: "k", BITVAVO_API_SECRET: "s" };
  const risky = { ...readyState(), cash: 0,
    pending: { symbol: "SOL", entry: 100, entryLow: 99.8, stop: 90, target: 105, allocation: 5, expiresAt: NOW + 600000, publishedAt: NOW - 1000 } };
  const result = await runExecutionPreflight({ state: risky, symbol: "SOL", env, now: NOW, storageConfigured: true, fetcher: fakeBitvavo });
  assert.equal(result.realExecution.ready, false);
  assert.equal(result.realExecution.riskPreview.ok, false);
  assert.ok(result.realExecution.riskPreview.stopLossEur > 0.1);
  assert.ok(result.realExecution.blockers.some((blocker) => blocker.code === "risk_per_trade_exceeded"));
  assert.ok(result.realExecution.checks.some((check) => check.code === "riskPerTrade" && !check.ok));
  assert.equal(result.ordersPlaced, 0);

  const stale = { ...readyState(), cadence: { ready: true, streak: 8, lastAt: NOW - 10 * 60000 } };
  const staleResult = await runExecutionPreflight({ state: stale, symbol: "SOL", env, now: NOW, storageConfigured: true, fetcher: fakeBitvavo });
  assert.equal(staleResult.realExecution.ready, false);
  assert.equal(staleResult.realExecution.deadMan.plannerStale, true);
  assert.ok(staleResult.realExecution.blockers.some((blocker) => blocker.code === "planner_stale"));
  assert.ok(staleResult.realExecution.checks.some((check) => check.code === "deadMan" && !check.ok));
});
