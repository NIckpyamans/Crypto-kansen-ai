import test from "node:test";
import assert from "node:assert/strict";
import { cancelOrder, placeMarketBuy, placeStopLoss } from "../lib/bitvavo-order.js";
import { auditOrderJournal } from "../lib/order-journal-audit.js";
import { ORDER_JOURNAL_KEY } from "../lib/order-journal-runtime.js";
import { decodeStoredJson, encodeStoredJson } from "../lib/store.js";
import { budgetMock } from "./budget-mock.js";

const NOW = 1_800_000_000_000;
const JOURNAL_KEY = "crypto-kansen-ai:sources:v1:" + ORDER_JOURNAL_KEY;
const json = (data) => ({ ok: true, status: 200, json: async () => data });

function withStore(handler) {
  const original = { fetch: globalThis.fetch, env: { ...process.env } };
  const db = new Map();
  Object.assign(process.env, {
    UPSTASH_REDIS_REST_URL: "https://redis.test", UPSTASH_REDIS_REST_TOKEN: "test",
    LIVE_TRADING_ENABLED: "1", BITVAVO_API_KEY: "key", BITVAVO_API_SECRET: "secret"
  });
  globalThis.fetch = async (url, init = {}) => {
    if (url === "https://redis.test") {
      const parts = JSON.parse(init.body);
      const budget = budgetMock(parts, db);
      if (budget) return json(budget);
      const [op, key, value] = parts;
      if (op === "SET") { db.set(key, value); return json({ result: "OK" }); }
      if (op === "EVAL") {
        const release = parts[1].includes("redis.call('DEL',KEYS[1])");
        if (release) { const ok = db.get(parts[3]) === parts[4]; if (ok) db.delete(parts[3]); return json({ result: ok ? 1 : 0 }); }
        return json({ result: 0 });
      }
      throw Error(op);
    }
    return handler(url, init, db);
  };
  const restore = () => {
    globalThis.fetch = original.fetch;
    for (const name of Object.keys(process.env)) if (!(name in original.env)) delete process.env[name];
    Object.assign(process.env, original.env);
  };
  return { db, restore, fetch: globalThis.fetch };
}

const readJournal = (db) => decodeStoredJson(db.get(JOURNAL_KEY));

test("order runtime writes intent before sending and blocks duplicate and quarantine", async () => {
  let sent = 0;
  let intentBeforeSend = false;
  let stopIntentBeforeSend = false;
  const h = withStore(async (url, init, db) => {
    if (url.includes("/v2/order") && (init.method || "GET") === "POST") {
      const body = JSON.parse(init.body);
      sent += 1;
      if (body.side === "buy") {
        intentBeforeSend = readJournal(db)?.orders?.at(-1)?.status === "intent";
        return json({ orderId: "o1", status: "filled", filledAmount: "0.0001", filledAmountQuote: "4.9", feePaid: "0.01", feeCurrency: "EUR" });
      }
      stopIntentBeforeSend = readJournal(db)?.orders?.at(-1)?.status === "intent";
      return json({ orderId: "stop1", status: "awaitingTrigger", amount: "0.0001", triggerPrice: "48000" });
    }
    if (url.includes("/v2/order") && init.method === "DELETE") {
      sent += 1;
      return json({ orderId: "stop1", status: "canceled", filledAmount: "0" });
    }
    throw Error(`unexpected:${url}`);
  });
  try {
    const buy = await placeMarketBuy({ market: "BTC-EUR", amountQuote: 5, operatorId: "ck-int-1", env: process.env, fetcher: h.fetch, now: () => NOW });
    assert.equal(buy.orderId, "o1");
    assert.equal(intentBeforeSend, true, "intent must exist in Redis before the POST leaves");
    assert.equal(sent, 1);
    let journal = readJournal(h.db);
    assert.equal(journal.orders.length, 1);
    assert.equal(journal.orders[0].status, "filled");
    assert.equal(journal.orders[0].orderId, "o1");

    await assert.rejects(
      () => placeMarketBuy({ market: "BTC-EUR", amountQuote: 5, operatorId: "ck-int-1", env: process.env, fetcher: h.fetch, now: () => NOW + 1000 }),
      /duplicate_order_intent/
    );
    assert.equal(sent, 1, "a duplicate intent never reaches Bitvavo");

    await placeStopLoss({ market: "BTC-EUR", amount: 0.0001, triggerPrice: 48000, operatorId: "ck-stop-1", env: process.env, fetcher: h.fetch, now: () => NOW + 2000 });
    assert.equal(stopIntentBeforeSend, true);
    assert.equal(readJournal(h.db).orders.at(-1).status, "open");
    await cancelOrder({ market: "BTC-EUR", orderId: "stop1", operatorId: "ck-stop-1", env: process.env, fetcher: h.fetch, now: () => NOW + 3000 });
    journal = readJournal(h.db);
    assert.equal(journal.orders.find((row) => row.orderId === "stop1").status, "canceled", "cancel resolves the original stop entry");
    assert.equal(sent, 3, "buy, stop and cancel requests were sent once each plus duplicate was blocked");

    const quarantined = { version: 1, updatedAt: NOW + 4000, orders: [{
      key: "q1", operatorId: "q1", type: "buy", side: "buy", market: "BTC-EUR", symbol: "BTC",
      status: "uncertain", orderId: null, createdAt: NOW + 4000, at: NOW + 4000,
      quarantined: true, quarantineReason: "timeout", quarantinedAt: NOW + 4000, resolvedAt: null,
      filledAmount: 0, filledQuote: 0, feePaid: 0, events: []
    }] };
    h.db.set(JOURNAL_KEY, encodeStoredJson(quarantined));
    await assert.rejects(
      () => placeMarketBuy({ market: "BTC-EUR", amountQuote: 5, operatorId: "ck-int-2", env: process.env, fetcher: h.fetch, now: () => NOW + 5000 }),
      /order_quarantine_active/
    );
    assert.equal(sent, 3, "a quarantined journal blocks new orders before any request");
  } finally { h.restore(); }
});

test("audit resolves a known stale order, quarantines an unknown one and clears after a fill", async () => {
  let mode = "canceled";
  const h = withStore(async (url) => {
    if (url.includes("/v2/order?")) {
      if (mode === "unreadable") return { ok: false, status: 500, json: async () => ({ error: "unknown", errorCode: 300 }) };
      if (mode === "filled") return json({ orderId: "old1", status: "filled", filledAmount: "0.0001", filledAmountQuote: "5", feePaid: "0.02" });
      return json({ orderId: "old1", status: "canceled", filledAmount: "0" });
    }
    throw Error(`unexpected:${url}`);
  });
  const stale = (key, orderId, status = "intent") => ({ version: 1, updatedAt: NOW - 600000, orders: [{
    key, operatorId: key, type: "buy", side: "buy", market: "BTC-EUR", symbol: "BTC", status, orderId,
    amountQuote: 5, createdAt: NOW - 600000, at: NOW - 600000, filledAmount: 0, filledQuote: 0, feePaid: 0, events: []
  }] });
  try {
    h.db.set(JOURNAL_KEY, encodeStoredJson(stale("s1", "old1")));
    let result = await auditOrderJournal({ state: { live: {} }, env: process.env, fetcher: h.fetch, now: NOW });
    assert.equal(result.blocked, false);
    assert.equal(result.checked, 1);
    assert.equal(readJournal(h.db).orders[0].status, "canceled");
    assert.equal(readJournal(h.db).orders[0].terminalAt !== null, true);

    mode = "unreadable";
    h.db.set(JOURNAL_KEY, encodeStoredJson(stale("s2", "old1", "sent")));
    result = await auditOrderJournal({ state: { live: {} }, env: process.env, fetcher: h.fetch, now: NOW });
    assert.equal(result.blocked, true, "an unreadable exchange order blocks new orders");
    const quarantined = readJournal(h.db).orders[0];
    assert.equal(quarantined.quarantined, true);
    assert.equal(quarantined.status, "quarantined");

    mode = "filled";
    result = await auditOrderJournal({ state: { live: {} }, env: process.env, fetcher: h.fetch, now: NOW + 1000 });
    assert.equal(result.blocked, false, "a confirmed fill clears quarantine");
    const filled = readJournal(h.db).orders[0];
    assert.equal(filled.status, "filled");
    assert.equal(filled.quarantined, false);
  } finally { h.restore(); }
});
