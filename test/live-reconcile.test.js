import test from "node:test";
import assert from "node:assert/strict";
import {
  balanceSnapshot, sameBalances, evaluateProtectiveStop, checkProtectiveStop,
  reconcileFromExchange, lookupUncertainPending
} from "../lib/live-reconcile.js";

const ENV = { BITVAVO_API_KEY: "key", BITVAVO_API_SECRET: "secret" };
const NOW = Date.parse("2026-12-22T12:00:00Z");
const json = (data) => ({ ok: true, status: 200, json: async () => data });
const stop = { orderId: "st1", market: "BTC-EUR", symbol: "BTC", amount: 0.0005, triggerPrice: 9910, status: "awaitingTrigger" };
const book = () => ({
  position: { symbol: "BTC", market: "BTC-EUR", units: 0.0005 },
  stopOrder: stop,
  trades: [{ buyOrderId: "b1", sellOrderId: "s1", units: 0.0005, buyFeePaid: 0.01, sellFeePaid: 0.01 }]
});
const preflight = (overrides = {}) => ({
  ok: true, eurAvailable: 5, openOrders: 1, holdings: [{ symbol: "BTC", available: "0.0005", inOrder: "0" }],
  openOrderRows: [{ orderId: "st1" }], ...overrides
});

test("balance snapshots compare totals with rounding tolerance", () => {
  const snapshot = balanceSnapshot([{ symbol: "eur", available: "5", inOrder: "0" }, { symbol: "BTC", available: "0.0005", inOrder: "0.0001" }, { symbol: "bad symbol!", available: "1" }]);
  assert.deepEqual(snapshot, { EUR: 5, BTC: 0.0006 });
  assert.equal(sameBalances(snapshot, { EUR: 5.0001, BTC: 0.00060001 }), true);
  assert.equal(sameBalances(snapshot, { EUR: 5.1, BTC: 0.0006 }), false);
});

test("protective stop checks detect active, filled, changed and missing stops", async () => {
  assert.equal(evaluateProtectiveStop(null, null, NOW).problem, "protective_stop_missing");
  const active = evaluateProtectiveStop(stop, { status: "awaitingTrigger", triggerPrice: "9910", remaining: "0.0005", filledAmount: "0" }, NOW);
  assert.equal(active.ok, true);
  assert.equal(active.status, "awaitingtrigger");
  const filled = evaluateProtectiveStop(stop, { status: "filled", triggerPrice: "9910", filledAmount: "0.0005" }, NOW);
  assert.equal(filled.ok, false); assert.equal(filled.filled, true); assert.equal(filled.problem, "stop_order_filled");
  assert.equal(evaluateProtectiveStop(stop, { status: "awaitingTrigger", triggerPrice: "9000", filledAmount: "0" }, NOW).problem, "stop_order_changed");
  assert.equal(evaluateProtectiveStop(stop, { status: "canceled", triggerPrice: "9910", filledAmount: "0" }, NOW).problem, "stop_order_missing");
  assert.equal(evaluateProtectiveStop(stop, { status: "awaitingTrigger", triggerPrice: "9910", remaining: "0.0002", filledAmount: "0" }, NOW).problem, "stop_order_amount_mismatch");

  const checked = await checkProtectiveStop({ stopOrder: stop, env: ENV, now: NOW,
    fetcher: async (url) => { assert.match(url, /orderId=st1/); return json({ orderId: "st1", status: "awaitingTrigger", triggerPrice: "9910", remainingAmount: "0.0005", filledAmount: "0", filledAmountQuote: "0" }); } });
  assert.equal(checked.ok, true);
  const unreadable = await checkProtectiveStop({ stopOrder: stop, env: ENV, now: NOW, fetcher: async () => { throw Error("offline"); } });
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.problem, "stop_order_unreadable");
});

test("account reconciliation confirms identical holdings and blocks missing coins or unexplained orders", () => {
  const clean = reconcileFromExchange({ book: book(), preflight: preflight(), now: NOW, tradesChecked: true,
    exchangeTrades: [
      { orderId: "b1", side: "buy", amount: "0.0005", price: "10000", fee: "0.01", feeCurrency: "EUR", timestamp: NOW - 1000 },
      { orderId: "s1", side: "sell", amount: "0.0005", price: "10000", fee: "0.01", feeCurrency: "EUR", timestamp: NOW - 500 }
    ] });
  assert.equal(clean.ok, true);
  assert.equal(clean.issues.length, 0);

  const missing = reconcileFromExchange({ book: book(), preflight: preflight({ holdings: [{ symbol: "BTC", available: "0", inOrder: "0" }] }), now: NOW });
  assert.equal(missing.ok, false);
  assert.equal(missing.blockers, 1);
  assert.equal(missing.issues[0].code, "position_mismatch");

  const extra = reconcileFromExchange({ book: book(), preflight: preflight({ openOrderRows: [{ orderId: "st1" }, { orderId: "x9", market: "SOL-EUR" }] }), now: NOW });
  assert.equal(extra.ok, true);
  assert.equal(extra.warnings, 1);
  assert.equal(extra.issues[0].code, "unexpected_open_order");

  const trades = reconcileFromExchange({ book: book(), preflight: preflight(), now: NOW, tradesChecked: true,
    exchangeTrades: [
      { orderId: "b1", side: "buy", amount: "0.0009", price: "9000", fee: "0.5", feeCurrency: "EUR", timestamp: NOW - 1000 },
      { orderId: "s1", side: "sell", amount: "0.0005", price: "10000", fee: "0.01", feeCurrency: "EUR", timestamp: NOW - 500 },
      { orderId: "zz", side: "buy", amount: "1", price: "1", fee: "0", timestamp: NOW - 100 }
    ] });
  assert.equal(trades.ok, true);
  const codes = trades.issues.map((issue) => issue.code);
  assert.ok(codes.includes("fee_mismatch"));
  assert.ok(codes.includes("unrecorded_trade"));

  const unavailable = reconcileFromExchange({ book: book(), preflight: { ok: false }, now: NOW });
  assert.equal(unavailable.ok, true);
  assert.equal(unavailable.warnings, 1);
  assert.equal(unavailable.issues[0].code, "reconciliation_unavailable");
});

test("an uncertain order without id is found from open orders, recent trades or an unchanged balance", async () => {
  const pending = { side: "buy", market: "BTC-EUR", symbol: "BTC", operatorId: "ck-buy", createdAt: NOW - 1000 };
  const open = await lookupUncertainPending({ pending, env: ENV, now: NOW,
    fetcher: async (url) => url.includes("/v2/ordersOpen") ? json([{ orderId: "o1", market: "BTC-EUR", side: "buy", status: "new", operatorId: "ck-buy" }]) : json([]) });
  assert.equal(open.found, true);
  assert.equal(open.via, "open_orders");
  assert.equal(open.order.orderId, "o1");

  const viaTrade = await lookupUncertainPending({ pending, env: ENV, now: NOW, fetcher: async (url) => {
    if (url.includes("/v2/ordersOpen")) return json([]);
    if (url.includes("/v2/trades")) return json([{ orderId: "t1", side: "buy", amount: "0.0005", price: "10000", fee: "0.01", feeCurrency: "EUR", timestamp: NOW - 500 }]);
    if (url.includes("/v2/order?")) return json({ orderId: "t1", status: "filled", filledAmount: "0.0005", filledAmountQuote: "5" });
    throw Error("unexpected " + url);
  } });
  assert.equal(viaTrade.found, true);
  assert.equal(viaTrade.via, "recent_trades");
  assert.equal(viaTrade.order.orderId, "t1");

  const empty = { ...pending, beforeBalances: { EUR: 5 } };
  const noFill = await lookupUncertainPending({ pending: empty, env: ENV, now: NOW, fetcher: async (url) => {
    if (url.includes("/v2/balance")) return json([{ symbol: "EUR", available: "5", inOrder: "0" }]);
    return json([]);
  } });
  assert.equal(noFill.found, false);
  assert.equal(noFill.noFill, true);
  assert.equal(noFill.via, "balance_snapshot");

  const changed = await lookupUncertainPending({ pending: empty, env: ENV, now: NOW, fetcher: async (url) => {
    if (url.includes("/v2/balance")) return json([{ symbol: "EUR", available: "0", inOrder: "0" }, { symbol: "BTC", available: "0.0005", inOrder: "0" }]);
    return json([]);
  } });
  assert.equal(changed.found, false);
  assert.equal(changed.balanceChanged, true);
  assert.equal(changed.current.BTC, 0.0005);
});
