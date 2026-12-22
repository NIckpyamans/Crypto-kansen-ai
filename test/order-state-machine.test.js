import test from "node:test";
import assert from "node:assert/strict";
import {
  ORDER_JOURNAL_LIMIT, ORDER_INTENT_STALE_MS, ORDER_QUARANTINE_MS,
  applyExchangeOrderToJournal, markOrderFailure, markOrderResult, normalizeOrderJournal,
  orderJournalBlocksNewOrders, quarantineOrder, recordOrderIntent, staleUnresolvedOrders, summarizeOrderJournal
} from "../lib/order-state-machine.js";

const NOW = 1_800_000_000_000;
const buyIntent = (overrides = {}) => ({
  type: "buy", market: "BTC-EUR", symbol: "BTC", side: "buy", amountQuote: 50,
  operatorId: "ck-buy-1", referencePrice: 100, ...overrides
});

test("order intent is idempotent and duplicate keys are refused", () => {
  const first = recordOrderIntent(null, { intent: buyIntent(), now: NOW });
  assert.equal(first.duplicate, false);
  assert.equal(first.order.status, "intent");
  assert.equal(first.journal.orders.length, 1);
  const second = recordOrderIntent(first.journal, { intent: buyIntent(), now: NOW + 1000 });
  assert.equal(second.duplicate, true);
  assert.equal(second.journal.orders.length, 1);
  const third = recordOrderIntent(first.journal, { intent: buyIntent({ operatorId: "ck-buy-1", type: "sell" }), now: NOW + 2000 });
  assert.equal(third.duplicate, true);
  assert.equal(third.journal.orders.length, 1);
});

test("exchange result updates status, fill, timeline, latency and slippage", () => {
  const started = recordOrderIntent(null, { intent: buyIntent(), now: NOW }).journal;
  const sent = markOrderResult(started, { operatorId: "ck-buy-1", order: { orderId: "o1", status: "open" }, at: NOW + 500 });
  assert.equal(sent.orders[0].orderId, "o1");
  assert.equal(sent.orders[0].status, "open");
  assert.equal(sent.orders[0].sentAt, NOW + 500);
  const filled = markOrderResult(sent, { key: "ck-buy-1", order: {
    orderId: "o1", status: "filled", filledAmount: 0.5, filledAmountQuote: 50.5, averagePrice: 101, feePaid: 0.02, feeCurrency: "EUR"
  }, at: NOW + 900 });
  const order = filled.orders[0];
  assert.equal(order.status, "filled");
  assert.equal(order.terminalAt, NOW + 900);
  assert.equal(order.events.map((event) => event.status).join(","), "intent,open,filled");
  const summary = summarizeOrderJournal(filled, { now: NOW + 1000 });
  assert.equal(summary.counts.filled, 1);
  assert.equal(summary.orders[0].symbol, "BTC");
  assert.equal(summary.orders[0].slippagePct, 1);
  assert.equal(summary.orders[0].latencyMs, 500);
  assert.equal(summary.orders[0].timeline.length, 3);
  assert.equal(summary.blocked, false);
});

test("definite exchange rejection is closed, connection failure is quarantined and blocks new orders", () => {
  const started = recordOrderIntent(null, { intent: buyIntent(), now: NOW }).journal;
  const rejected = markOrderFailure(started, { operatorId: "ck-buy-1", error: "bitvavo_error_101", at: NOW + 100 });
  assert.equal(rejected.orders[0].status, "rejected");
  assert.equal(rejected.orders[0].quarantined, false);
  assert.equal(orderJournalBlocksNewOrders(rejected, { now: NOW + 1000 }).blocked, false);

  const uncertain = markOrderFailure(started, { operatorId: "ck-buy-1", error: "bitvavo_connection_failed", at: NOW + 100 });
  assert.equal(uncertain.orders[0].status, "uncertain");
  assert.equal(uncertain.orders[0].quarantined, true);
  const blocked = orderJournalBlocksNewOrders(uncertain, { now: NOW + 1000 });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.unresolved[0], "ck-buy-1");
  assert.match(blocked.reasons[0], /quarantaine/i);

  const resolved = applyExchangeOrderToJournal(uncertain, {
    operatorId: "ck-buy-1", order: { orderId: "o1", status: "canceled", filledAmount: 0 }, now: NOW + 2000
  });
  assert.equal(resolved.orders[0].status, "canceled");
  assert.equal(resolved.orders[0].quarantined, false);
  assert.ok(resolved.orders[0].resolvedAt);
  assert.equal(orderJournalBlocksNewOrders(resolved, { now: NOW + 3000 }).blocked, false);
});

test("quarantine can be set directly and expires after the quarantine window", () => {
  const started = recordOrderIntent(null, { intent: buyIntent(), now: NOW }).journal;
  const quarantined = quarantineOrder(started, { operatorId: "ck-buy-1", reason: "open order niet herkend", at: NOW + 200 });
  assert.equal(quarantined.orders[0].status, "quarantined");
  assert.equal(orderJournalBlocksNewOrders(quarantined, { now: NOW + 500 }).blocked, true);
  assert.equal(orderJournalBlocksNewOrders(quarantined, { now: NOW + 200 + ORDER_QUARANTINE_MS + 1 }).blocked, false);
  const summary = summarizeOrderJournal(quarantined, { now: NOW + 500 });
  assert.equal(summary.counts.quarantined, 1);
  assert.equal(summary.quarantined.length, 1);
  assert.equal(summary.blockingReasons.length, 1);
});

test("stale unresolved orders skip recent orders, book matches and resolved orders", () => {
  let journal = recordOrderIntent(null, { intent: buyIntent({ operatorId: "old-buy" }), now: NOW }).journal;
  journal = recordOrderIntent(journal, { intent: buyIntent({ operatorId: "book-stop", type: "stopLoss", amount: 0.5, triggerPrice: 90 }), now: NOW }).journal;
  journal = recordOrderIntent(journal, { intent: buyIntent({ operatorId: "fresh-buy" }), now: NOW + ORDER_INTENT_STALE_MS + 500 }).journal;
  const book = { stopOrder: { operatorId: "book-stop", orderId: "s1" } };
  const stale = staleUnresolvedOrders(journal, { book, now: NOW + ORDER_INTENT_STALE_MS + 1000 });
  assert.deepEqual(stale.map((order) => order.operatorId), ["old-buy"]);
  assert.equal(orderJournalBlocksNewOrders(journal, { now: NOW + ORDER_INTENT_STALE_MS + 1000 }).blocked, true);
  const sentBook = recordOrderIntent(journal, { intent: buyIntent({ operatorId: "pending-buy" }), now: NOW }).journal;
  const staleWithPending = staleUnresolvedOrders(sentBook, { book: { pendingOrder: { operatorId: "pending-buy" } }, now: NOW + ORDER_INTENT_STALE_MS + 1000 });
  assert.equal(staleWithPending.some((order) => order.operatorId === "pending-buy"), false);
});

test("journal normalization is safe and bounded, and summary is newest first", () => {
  const malformed = normalizeOrderJournal({ updatedAt: "x", orders: [null, { key: "a", status: "FILLED", events: "no", amountQuote: -5 }] });
  assert.equal(malformed.version, 1);
  assert.equal(malformed.orders.length, 1);
  assert.equal(malformed.orders[0].status, "filled");
  assert.deepEqual(malformed.orders[0].events, []);
  assert.equal(summarizeOrderJournal(malformed).counts.total, 1);

  let journal = null;
  for (let i = 0; i < ORDER_JOURNAL_LIMIT + 5; i++) {
    journal = recordOrderIntent(journal, { intent: buyIntent({ operatorId: `bulk-${i}` }), now: NOW + i }).journal;
  }
  assert.equal(normalizeOrderJournal(journal).orders.length, ORDER_JOURNAL_LIMIT);
  const summary = summarizeOrderJournal(journal, { now: NOW + 1000, limit: 3 });
  assert.equal(summary.orders.length, 3);
  assert.equal(summary.orders[0].operatorId, `bulk-${ORDER_JOURNAL_LIMIT + 4}`);
  assert.equal(summary.orders[2].operatorId, `bulk-${ORDER_JOURNAL_LIMIT + 2}`);
});
