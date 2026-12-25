import test from "node:test";
import assert from "node:assert/strict";
import { liveCaps, syncLive } from "../lib/live.js";
import { emergencyExitLive, recoverOrderOnDemand } from "../lib/live-actions.js";
import { initialLedger } from "../lib/paper.js";

const ENV = { LIVE_TRADING_ENABLED: "1", BITVAVO_API_KEY: "key", BITVAVO_API_SECRET: "secret" };
const HOUR = 3600000;
const winningEvents = () => Array.from({ length: 30 }, (_, i) => ({ type: "closed", at: 1000 + i * 6 * HOUR, symbol: "BTC", net: 0.1 + i * 0.01 }));
const readyState = () => ({ ...initialLedger(), events: winningEvents(), realized: 7.35, wins: 30, losses: 0,
  cadence: { ready: true }, lastCheck: { entryReady: true } });
const json = (data) => ({ ok: true, json: async () => data });
const healthyBook = { bids: [[9999, 10]], asks: [[10001, 10]] };

test("depth and slippage block a live buy before any order is sent", async () => {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push((init.method || "GET") + " " + url);
    if (url.endsWith("/v2/balance")) return json([{ symbol: "EUR", available: "50", inOrder: "0" }]);
    if (url.endsWith("/v2/ordersOpen")) return json([]);
    if (url.endsWith("/v2/BTC-EUR/book?depth=25")) return json({ bids: [[10000, 20]], asks: [[10002, 0.0001], [11000, 50]] });
    throw Error("no order expected: " + url);
  };
  const state = { ...readyState(), tradingMode: "live", cash: 0,
    position: { symbol: "BTC", allocation: 50, publishedAt: 1000, units: 0.005, entry: 10000, stop: 9910, target: 10500 } };
  const result = await syncLive(state, { market: { quotes: { BTC: { bid: 10000, ask: 10001 } } }, env: ENV, fetcher, now: 2000, waitMs: 0 });
  assert.equal(result.status, "aborted");
  assert.equal(result.reason, "slippage_too_high");
  assert.equal(state.tradingMode, "paper");
  assert.equal(calls.some((call) => call.startsWith("POST")), false);
  assert.equal(state.live.lastDepth.ok, false);
});

test("LIVE_CANARY_EUR caps the first live order and records it in the audit", async () => {
  const posts = [];
  const fetcher = async (url, init = {}) => {
    const method = init.method || "GET";
    if (url.endsWith("/v2/balance")) return json([{ symbol: "EUR", available: "50", inOrder: "0" }]);
    if (url.endsWith("/v2/ordersOpen")) return json([]);
    if (url.endsWith("/v2/BTC-EUR/book?depth=25")) return json(healthyBook);
    if (method === "POST") {
      const body = JSON.parse(init.body); posts.push(body);
      if (body.orderType === "stopLoss") return json({ orderId: "st1", status: "awaitingTrigger", triggerPrice: body.triggerAmount });
      return json({ orderId: "b1", status: "filled", filledAmount: "0.00005", filledAmountQuote: body.amountQuote, feePaid: "0.01", feeCurrency: "EUR" });
    }
    throw Error("unexpected " + url);
  };
  const state = { ...readyState(), tradingMode: "live", cash: 0,
    position: { symbol: "BTC", allocation: 50, publishedAt: 1000, units: 0.00005, entry: 10000, stop: 9910, target: 10500 } };
  const env = { ...ENV, LIVE_CANARY_EUR: "5" };
  const result = await syncLive(state, { market: { quotes: { BTC: { bid: 10000, ask: 10001 } } }, env, fetcher, now: 2000, waitMs: 0 });
  assert.equal(result.status, "ok");
  assert.equal(posts[0].orderType, "market");
  assert.equal(posts[0].amountQuote, "5");
  assert.equal(posts[1].orderType, "stopLoss");
  assert.equal(posts[1].amount, "0.00005");
  assert.equal(posts[1].triggerAmount, "9910");
  assert.ok(state.live.audit.some((entry) => entry.type === "live-buy" && entry.canary === true && entry.amountQuote === 5));
  assert.equal(state.live.stopOrder.orderId, "st1");
});

test("emergency exit only sells a tracked live position and cancels its stop first", async () => {
  const idle = { ...readyState(), tradingMode: "live", live: { audit: [], position: null, trades: [], blocked: null } };
  let calls = 0;
  const none = await emergencyExitLive(idle, { env: ENV, fetcher: async () => { calls += 1; }, now: 5000, waitMs: 0 });
  assert.equal(none.status, "no_position");
  assert.equal(calls, 0);

  const seen = [];
  const fetcher = async (url, init = {}) => {
    const method = init.method || "GET";
    seen.push(method + " " + url.replace("https://api.bitvavo.com", ""));
    if (method === "GET" && url.includes("/v2/order?")) return json({ orderId: "st1", status: "awaitingTrigger", filledAmount: "0", filledAmountQuote: "0" });
    if (method === "DELETE") return json({ orderId: "st1", status: "canceled", filledAmount: "0", filledAmountQuote: "0" });
    if (method === "POST") return json({ orderId: "x1", status: "filled", filledAmount: "0.0004995", filledAmountQuote: "5.3", feePaid: "0.01", feeCurrency: "EUR" });
    throw Error("unexpected " + url);
  };
  const state = { ...readyState(), tradingMode: "live", live: { audit: [], trades: [], blocked: null,
    position: { symbol: "BTC", market: "BTC-EUR", units: 0.0005, spentEur: 5, openedAt: 1000, entry: 10000, stop: 9910 },
    stopOrder: { orderId: "st1", market: "BTC-EUR", symbol: "BTC", amount: 0.0005, triggerPrice: 9910, operatorId: "ck-stop", status: "awaitingTrigger" } } };
  const result = await emergencyExitLive(state, { env: ENV, fetcher, now: 5000, waitMs: 0 });
  assert.equal(result.status, "ok");
  assert.ok(Math.abs(result.pnlEur - 0.3) < 1e-9);
  assert.equal(state.live.position, null);
  assert.equal(state.live.stopOrder, undefined);
  assert.equal(state.live.trades.length, 1);
  assert.equal(state.tradingMode, "paper");
  assert.equal(state.live.blocked.reason, "emergency_exit");
  assert.ok(seen.some((call) => call.startsWith("DELETE /v2/order?")));
  assert.ok(state.live.audit.some((entry) => entry.type === "live-emergency-exit"));
});

test("order recovery requires confirmation for an uncertain order and books an exchange fill safely", async () => {
  const uncertain = { ...readyState(), live: { audit: [], position: null, trades: [], blocked: null,
    pendingOrder: { side: "buy", market: "BTC-EUR", symbol: "BTC", amountQuote: 5, operatorId: "ck-buy", orderId: null,
      status: "unknown", uncertain: true, amount: 5, createdAt: 1000, at: 1000 } } };
  const ask = await recoverOrderOnDemand(uncertain, { env: ENV, now: 2000 });
  assert.equal(ask.status, "uncertain");
  assert.equal(ask.requiresConfirmation, true);
  assert.ok(uncertain.live.pendingOrder);
  const cleared = await recoverOrderOnDemand(uncertain, { env: ENV, now: 2000, confirmNoFill: true });
  assert.equal(cleared.status, "cleared");
  assert.equal(uncertain.live.pendingOrder, undefined);

  const posts = [];
  const fetcher = async (url, init = {}) => {
    const method = init.method || "GET";
    if (method === "GET" && url.includes("/v2/order?")) return json({ orderId: "b0", status: "filled", filledAmount: "0.0005", filledAmountQuote: "5", feePaid: "0.01", feeCurrency: "EUR" });
    if (method === "POST") {
      const body = JSON.parse(init.body); posts.push(body);
      return json({ orderId: "st9", status: "awaitingTrigger", triggerPrice: body.triggerAmount });
    }
    throw Error("unexpected " + url);
  };
  const state = { ...readyState(), tradingMode: "live", cash: 0,
    position: { symbol: "BTC", allocation: 5, publishedAt: 1000, units: 0.0005, entry: 10000, stop: 9910, target: 10500 },
    live: { audit: [], position: null, trades: [], blocked: null,
      pendingOrder: { side: "buy", market: "BTC-EUR", symbol: "BTC", amountQuote: 5, operatorId: "ck-buy", orderId: "b0",
        status: "new", uncertain: false, amount: 5, createdAt: 1000, at: 1000 } } };
  const recovered = await recoverOrderOnDemand(state, { env: ENV, fetcher, now: 3000 });
  assert.equal(recovered.status, "recovered");
  assert.equal(state.live.position.units, 0.0005);
  assert.equal(state.live.pendingOrder, undefined);
  assert.equal(posts[0].orderType, "stopLoss");
  assert.equal(state.live.stopOrder.orderId, "st9");
});
