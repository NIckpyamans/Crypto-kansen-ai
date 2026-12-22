import test from "node:test";
import assert from "node:assert/strict";
import {
  applyBuyFill, applySellFill, buyPositionFromOrder, classifyOrderFill, isTerminalOrderStatus,
  normalizePendingOrder, pendingOrderFrom, reconcilePendingOrder, recoveryBlockers
} from "../lib/order-recovery.js";
import { schedulerDay } from "../lib/cadence.js";

const T0 = Date.parse("2026-12-22T10:00:00Z");
const order = (overrides = {}) => ({ orderId: "o1", status: "filled", filledAmount: 0.001, filledAmountQuote: 10,
  averagePrice: 10000, feePaid: 0.025, feeCurrency: "EUR", ...overrides });
const paperPosition = { symbol: "BTC", entry: 10000, stop: 9910, target: 10500, allocation: 10, openedAt: T0 - 1000, publishedAt: T0 - 2000 };

test("order status classification separates full, partial, pending, rejected and unknown outcomes", () => {
  assert.equal(isTerminalOrderStatus("filled"), true);
  assert.equal(isTerminalOrderStatus("partiallyFilled"), false);
  assert.equal(isTerminalOrderStatus("canceled"), true);
  const full = classifyOrderFill(order(), { side: "buy", amountQuote: 10 });
  assert.equal(full.state, "filled");
  assert.equal(full.terminal, true);
  assert.equal(full.remainingQuote, 0);

  const partial = classifyOrderFill(order({ status: "partiallyFilled", filledAmount: 0.0004, filledAmountQuote: 4 }), { side: "buy", amountQuote: 10 });
  assert.equal(partial.state, "partial");
  assert.equal(partial.terminal, false);
  assert.equal(partial.remainingQuote, 6);
  assert.equal(partial.remainingAmount, null);

  const canceledPartial = classifyOrderFill(order({ status: "canceled", filledAmount: 0.0004, filledAmountQuote: 4 }), { side: "buy", amountQuote: 10 });
  assert.equal(canceledPartial.state, "partial");
  assert.equal(canceledPartial.terminal, true, "a canceled order with a fill is a terminal partial fill");

  const canceledEmpty = classifyOrderFill(order({ status: "canceled", filledAmount: 0, filledAmountQuote: 0 }), { side: "sell", amount: 0.001 });
  assert.equal(canceledEmpty.state, "rejected");
  assert.equal(canceledEmpty.rejected, true);
  assert.equal(canceledEmpty.remainingAmount, 0.001);

  const pending = classifyOrderFill({ orderId: "o2", status: "new" }, { side: "sell", amount: 0.5 });
  assert.equal(pending.state, "pending");
  assert.equal(pending.terminal, false);

  assert.equal(classifyOrderFill({}, {}).state, "unknown");
  assert.equal(classifyOrderFill({ status: "filled", filledAmount: 0 }, {}).state, "unknown", "a filled status without a fill is not trusted");
});

test("an uncertain order blocks recovery and is never treated as filled or rejected", () => {
  const uncertain = pendingOrderFrom({ intent: { side: "buy", symbol: "BTC", market: "BTC-EUR", amountQuote: 10, operatorId: "ck-1" },
    order: { status: "unknown" }, now: T0 });
  assert.equal(uncertain.uncertain, true);
  assert.equal(uncertain.orderId, null);
  assert.deepEqual(recoveryBlockers({ pendingOrder: uncertain }).map((item) => item.code), ["order_outcome_uncertain"]);
  const reconciled = reconcilePendingOrder({ book: { pendingOrder: uncertain } });
  assert.equal(reconciled.resolved, false);
  assert.equal(reconciled.book.pendingOrder.uncertain, true);
  assert.equal(normalizePendingOrder({ side: "withdraw" }), null);
  assert.equal(normalizePendingOrder(null), null);
});

test("a pending sell order with an order id requires reconciliation before any new order", () => {
  const pending = pendingOrderFrom({ intent: { side: "sell", market: "BTC-EUR", amount: 0.0004995, operatorId: "ck-sell" },
    order: { orderId: "s9", status: "new" }, now: T0 });
  assert.equal(pending.uncertain, false);
  assert.deepEqual(recoveryBlockers({ pendingOrder: pending }).map((item) => item.code), ["order_recovery_required"]);

  const stillOpen = reconcilePendingOrder({ book: { pendingOrder: pending }, order: order({ orderId: "s9", status: "new", filledAmount: 0, filledAmountQuote: 0 }), now: T0 + 1000 });
  assert.equal(stillOpen.resolved, false);
  assert.equal(stillOpen.book.pendingOrder.orderId, "s9");
  assert.equal(stillOpen.outcome.state, "pending");

  const filled = reconcilePendingOrder({ book: { pendingOrder: pending }, order: order({ orderId: "s9", filledAmount: 0.0004995, filledAmountQuote: 5.2, averagePrice: 10410 }), now: T0 + 2000 });
  assert.equal(filled.resolved, true);
  assert.equal(filled.book.pendingOrder, undefined, "a terminal order is removed from the stored open order");
  assert.equal(filled.resolvedOrder.orderId, "s9");
  assert.equal(filled.resolvedOrder.side, "sell");
  assert.equal(filled.outcome.state, "filled");
  assert.deepEqual(recoveryBlockers(filled.book), []);
});

test("a full or partial buy fill creates the tracked position from the real fill only", () => {
  const full = applyBuyFill({ book: { audit: [], trades: [] }, paperPosition, order: order(), intent: { amountQuote: 10, operatorId: "ck-buy" }, now: T0 });
  assert.equal(full.status, "filled");
  assert.equal(full.reason, null);
  assert.equal(full.position.units, 0.001);
  assert.equal(full.position.spentEur, 10);
  assert.equal(full.position.orderId, "o1");
  assert.equal(full.position.averagePrice, 10000);
  assert.equal(full.position.feePaid, 0.025);
  assert.equal(full.position.paperOpenedAt, T0 - 1000);
  assert.equal(full.position.stop, 9910);
  assert.equal(full.event.type, "live-buy");
  assert.equal(full.book.audit.at(-1).type, "live-buy");

  const partial = applyBuyFill({ book: { audit: [], trades: [] }, paperPosition,
    order: order({ status: "partiallyFilled", filledAmount: 0.0004, filledAmountQuote: 4 }), intent: { amountQuote: 10 }, now: T0 });
  assert.equal(partial.status, "partial");
  assert.equal(partial.reason, "buy_partially_filled");
  assert.equal(partial.position.units, 0.0004, "only the filled units become the live position");
  assert.equal(partial.position.spentEur, 4, "only the filled euro amount is booked");
  assert.equal(partial.event.type, "live-buy-partial");
  assert.equal(partial.book.audit.at(-1).partiallyFilled, true);

  const unfilled = applyBuyFill({ book: { audit: [], trades: [] }, paperPosition,
    order: order({ status: "canceled", filledAmount: 0, filledAmountQuote: 0 }), intent: { amountQuote: 10 }, now: T0 });
  assert.equal(unfilled.status, "none");
  assert.equal(unfilled.position, null);
  assert.equal(unfilled.reason, "buy_not_filled");
  assert.equal(unfilled.book.audit.at(-1).type, "live-buy-unfilled");

  const unreadable = applyBuyFill({ book: { audit: [], trades: [] }, paperPosition,
    order: { orderId: "o3", status: "filled", filledAmount: 0, filledAmountQuote: 10 }, intent: { amountQuote: 10 }, now: T0 });
  assert.equal(unreadable.position, null);
  assert.equal(unreadable.reason, "buy_fill_unreadable", "a euro fill without units is not silently ignored");

  assert.equal(buyPositionFromOrder({ paperPosition, order: { status: "new" }, intent: { amountQuote: 10 } }).position, null);
});

test("a full sell of the 99.9% amount closes the position and books the result", () => {
  const tracked = { symbol: "BTC", market: "BTC-EUR", units: 0.001, spentEur: 10, orderId: "b1", openedAt: T0 - 5000,
    averagePrice: 10000, feePaid: 0.025, feeCurrency: "EUR", paperOpenedAt: T0 - 6000 };
  const result = applySellFill({ book: { audit: [], trades: [] }, tracked,
    order: order({ orderId: "s1", filledAmount: 0.000999, filledAmountQuote: 10.5, averagePrice: 10510, feePaid: 0.02625 }),
    intent: { amount: 0.000999, operatorId: "ck-sell" }, requestedAmount: 0.000999, now: T0 });
  assert.equal(result.status, "filled");
  assert.equal(result.complete, true);
  assert.equal(result.tracked, null);
  assert.equal(result.book.position, null);
  assert.equal(result.book.trades.length, 1);
  const trade = result.book.trades[0];
  assert.equal(trade.symbol, "BTC");
  assert.equal(trade.buyOrderId, "b1");
  assert.equal(trade.sellOrderId, "s1");
  assert.equal(trade.spentEur, 10);
  assert.equal(trade.proceedsEur, 10.5);
  assert.ok(Math.abs(trade.pnlEur - 0.5) < 1e-9);
  assert.equal(trade.partial, false);
  assert.equal(trade.day, schedulerDay(T0));
  assert.equal(trade.buyFeePaid, 0.025);
  assert.equal(trade.sellFeePaid, 0.02625);
  assert.equal(trade.buyAveragePrice, 10000);
  assert.equal(trade.sellAveragePrice, 10510);
  assert.equal(trade.paperOpenedAt, T0 - 6000);
  assert.equal(result.event.type, "live-sell");
});

test("a partial sell books only the sold units and leaves the remainder for one later sell", () => {
  const tracked = { symbol: "BTC", market: "BTC-EUR", units: 0.001, spentEur: 10, orderId: "b1", openedAt: T0 - 5000, feePaid: 0.025, feeCurrency: "EUR" };
  const partial = applySellFill({ book: { audit: [], trades: [] }, tracked,
    order: order({ orderId: "s2", status: "partiallyFilled", filledAmount: 0.0004, filledAmountQuote: 4.2, averagePrice: 10500 }),
    intent: { amount: 0.000999 }, requestedAmount: 0.000999, now: T0 });
  assert.equal(partial.status, "partial");
  assert.equal(partial.reason, "sell_partially_filled");
  assert.equal(partial.complete, false);
  assert.equal(partial.soldUnits, 0.0004);
  assert.ok(Math.abs(partial.remainingUnits - 0.0006) < 1e-12);
  assert.ok(Math.abs(partial.tracked.units - 0.0006) < 1e-12);
  assert.ok(Math.abs(partial.tracked.spentEur - 6) < 1e-9, "remaining cost is reduced proportionally");
  assert.equal(partial.tracked.orderId, "b1", "the original buy order id stays for the paper link");
  assert.equal(partial.trade.partial, true);
  assert.equal(partial.trade.units, 0.0004);
  assert.ok(Math.abs(partial.trade.pnlEur - 0.2) < 1e-9);
  assert.equal(partial.event.type, "live-sell-partial");
  assert.ok(Math.abs(partial.event.remainingUnits - 0.0006) < 1e-12);

  const remainder = applySellFill({ book: partial.book, tracked: partial.tracked,
    order: order({ orderId: "s3", filledAmount: 0.0006, filledAmountQuote: 6.3, averagePrice: 10500 }),
    intent: { amount: 0.0006 }, requestedAmount: 0.0006, now: T0 + 60000 });
  assert.equal(remainder.status, "filled");
  assert.equal(remainder.tracked, null);
  assert.equal(remainder.book.trades.length, 2);
  assert.equal(remainder.book.trades[1].sellOrderId, "s3");
  assert.ok(Math.abs(remainder.book.trades[1].spentEur - 6) < 1e-9);
  assert.ok(Math.abs(remainder.book.trades[1].pnlEur - 0.3) < 1e-9);
});

test("an unfilled sell keeps the tracked position untouched and sells nothing twice", () => {
  const tracked = { symbol: "BTC", market: "BTC-EUR", units: 0.001, spentEur: 10, orderId: "b1", openedAt: T0 - 5000 };
  const result = applySellFill({ book: { audit: [], trades: [] }, tracked,
    order: order({ orderId: "s4", status: "canceled", filledAmount: 0, filledAmountQuote: 0 }),
    intent: { amount: 0.000999 }, requestedAmount: 0.000999, now: T0 });
  assert.equal(result.status, "none");
  assert.equal(result.reason, "sell_not_filled");
  assert.equal(result.trade, null);
  assert.equal(result.book.trades.length, 0);
  assert.deepEqual(result.book.position, tracked);
  assert.equal(result.book.audit.at(-1).type, "live-sell-unfilled");
  const missing = applySellFill({ book: { audit: [], trades: [] }, tracked: null, order: order(), intent: {}, now: T0 });
  assert.equal(missing.reason, "position_missing");
});

test("restart recovery reconciles a stored order once and does not create a duplicate position", () => {
  const intent = { side: "buy", market: "BTC-EUR", symbol: "BTC", amountQuote: 10, operatorId: "ck-buy-1" };
  const stored = pendingOrderFrom({ intent, order: { orderId: "b9", status: "new" }, now: T0 - 60000 });
  let book = { audit: [], trades: [], pendingOrder: stored };
  assert.equal(recoveryBlockers(book).length, 1);
  const lookup = order({ orderId: "b9", filledAmount: 0.001, filledAmountQuote: 10 });
  const reconciled = reconcilePendingOrder({ book, order: lookup, now: T0 });
  assert.equal(reconciled.resolved, true);
  book = reconciled.book;
  const applied = applyBuyFill({ book, paperPosition, order: reconciled.resolvedOrder, intent: { ...intent, amountQuote: stored.amountQuote }, now: T0 });
  assert.equal(applied.status, "filled");
  assert.equal(applied.book.position.orderId, "b9");
  assert.equal(applied.book.position.units, 0.001);
  assert.deepEqual(recoveryBlockers(applied.book), []);
  assert.deepEqual(recoveryBlockers({ pendingOrder: null }), []);
});
