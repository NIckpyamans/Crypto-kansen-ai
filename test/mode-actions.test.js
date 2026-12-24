import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import handler from "../api/mode.js";
import { initialLedger } from "../lib/paper.js";
import { budgetMock } from "./budget-mock.js";
import { decodeStoredJson, encodeStoredJson } from "../lib/store.js";

const key = "crypto-kansen-ai:paper-state:v2";
const json = (data) => ({ ok: true, json: async () => data });
const now = Date.now();

function harness(initialState, bitvavo) {
  const original = { fetch: globalThis.fetch, env: { ...process.env } };
  const db = new Map([[key, encodeStoredJson(initialState)]]);
  const bitvavoCalls = [];
  Object.assign(process.env, {
    UPSTASH_REDIS_REST_URL: "https://redis.test", UPSTASH_REDIS_REST_TOKEN: "test",
    CRON_SECRET: "test", APP_USER: "nick",
    APP_PASSWORD_HASH: createHash("sha256").update("crypto-kansen-ai:test").digest("hex"),
    LIVE_TRADING_ENABLED: "1", BITVAVO_API_KEY: "key", BITVAVO_API_SECRET: "secret"
  });
  globalThis.fetch = async (url, init = {}) => {
    if (url === "https://redis.test") {
      const parts = JSON.parse(init.body);
      const budget = budgetMock(parts, db);
      if (budget) return json(budget);
      const [op, lock, value] = parts;
      if (op === "SET") { db.set(lock, value); return json({ result: "OK" }); }
      if (op === "EVAL") {
        if (parts[1].includes("redis.call('SET',KEYS[2]")) {
          const ok = db.get(parts[3]) === parts[5];
          if (ok) { db.set(parts[4], parts[6]); db.delete(parts[3]); }
          return json({ result: ok ? 1 : 0 });
        }
        const ok = db.get(parts[3]) === parts[4];
        if (ok) db.delete(parts[3]);
        return json({ result: ok ? 1 : 0 });
      }
      throw Error(op);
    }
    const method = init.method || "GET";
    bitvavoCalls.push({ method, url, body: init.body ? JSON.parse(init.body) : null });
    if (url === "https://api.bitvavo.com/v2/balance") return json([{ symbol: "EUR", available: "55", inOrder: "0" }]);
    if (url === "https://api.bitvavo.com/v2/ordersOpen") return json([]);
    return bitvavo(method, url, init);
  };
  const auth = "Basic " + Buffer.from("nick:test").toString("base64");
  const call = async (method, body, extraHeaders = {}) => {
    const response = {
      statusCode: 200, headers: {}, body: null,
      setHeader(name, value) { this.headers[name] = value; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; }
    };
    await handler({ method, headers: { authorization: auth, ...extraHeaders }, body }, response);
    return response;
  };
  const stored = () => decodeStoredJson(db.get(key));
  const restore = () => {
    globalThis.fetch = original.fetch;
    for (const name of Object.keys(process.env)) if (!(name in original.env)) delete process.env[name];
    Object.assign(process.env, original.env);
  };
  return { call, stored, bitvavoCalls, restore };
}

const ready = () => ({ ...initialLedger(), cadence: { ready: true }, lastCheck: { entryReady: true } });

test("POST /api/mode emergency_exit requires confirmation, refuses without a tracked position and sells safely", async () => {
  const idle = harness(ready(), () => { throw Error("no Bitvavo order expected"); });
  try {
    const missing = await idle.call("POST", { action: "emergency_exit" });
    assert.equal(missing.statusCode, 400);
    assert.equal(missing.body.error, "confirmation_required");
    const none = await idle.call("POST", { action: "emergency_exit", confirm: true, phrase: "NOODUITSTAP" });
    assert.equal(none.statusCode, 409);
    assert.equal(none.body.error, "no_live_position");
    assert.equal(idle.bitvavoCalls.some((call) => call.method !== "GET"), false);
    assert.equal(idle.stored().live, undefined);
  } finally { idle.restore(); }

  const state = { ...ready(), tradingMode: "live", live: {
    audit: [], trades: [], blocked: null,
    position: { symbol: "BTC", market: "BTC-EUR", units: 0.0005, spentEur: 5, openedAt: 1000, entry: 10000, stop: 9910 },
    stopOrder: { orderId: "st1", market: "BTC-EUR", symbol: "BTC", amount: 0.0005, triggerPrice: 9910, operatorId: "ck-1000-BTC-stop", status: "awaitingTrigger" }
  } };
  const env = harness(state, (method, url) => {
    if (method === "GET" && url.includes("/v2/order?")) return json({ orderId: "st1", status: "awaitingTrigger", filledAmount: "0", filledAmountQuote: "0" });
    if (method === "DELETE" && url.includes("/v2/order?")) return json({ orderId: "st1", status: "canceled", filledAmount: "0", filledAmountQuote: "0" });
    if (method === "POST" && url === "https://api.bitvavo.com/v2/order") return json({ orderId: "s1", status: "filled", filledAmount: "0.0004995", filledAmountQuote: "5.3", feePaid: "0.01", feeCurrency: "EUR" });
    throw Error("unexpected Bitvavo call " + method + " " + url);
  });
  try {
    const response = await env.call("POST", { action: "emergency_exit", confirm: true, phrase: "NOODUITSTAP" });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.action.status, "ok");
    assert.equal(response.body.mode, "paper");
    assert.equal(response.body.blocked.reason, "emergency_exit");
    assert.equal(response.body.position, null);
    const saved = env.stored();
    assert.equal(saved.tradingMode, "paper");
    assert.equal(saved.live.position, null);
    assert.equal(saved.live.stopOrder, undefined);
    assert.equal(saved.live.trades.length, 1);
    assert.ok(saved.live.audit.some((entry) => entry.type === "live-emergency-exit"));
    const order = env.bitvavoCalls.find((call) => call.method === "POST");
    assert.equal(order.body.side, "sell");
    assert.equal(order.body.orderType, "market");
    assert.equal(order.body.amount, "0.0004995");
    assert.equal(env.bitvavoCalls.filter((call) => call.method === "DELETE").length, 1);
    assert.ok(env.bitvavoCalls.findIndex((call) => call.method === "DELETE") < env.bitvavoCalls.findIndex((call) => call.method === "POST" && call.url.endsWith("/v2/order")));
  } finally { env.restore(); }
});

test("POST /api/mode recover_order clears an uncertain order only after confirmation and recovers a filled buy with a stop", async () => {
  const uncertainState = { ...ready(), tradingMode: "paper", live: { audit: [], position: null, trades: [], blocked: null,
    pendingOrder: { side: "buy", market: "BTC-EUR", symbol: "BTC", amountQuote: 5, operatorId: "ck-buy", orderId: null,
      status: "unknown", uncertain: true, amount: 5, createdAt: 1000, at: 1000 } } };
  const pending = harness(uncertainState, () => { throw Error("no Bitvavo order expected"); });
  try {
    const ask = await pending.call("POST", { action: "recover_order", phrase: "ORDER HERSTELLEN" });
    assert.equal(ask.statusCode, 200);
    assert.equal(ask.body.action.status, "uncertain");
    assert.equal(ask.body.action.requiresConfirmation, true);
    assert.equal(pending.stored().live.pendingOrder.orderId, null);
    assert.equal(pending.bitvavoCalls.some((call) => call.url.includes("/v2/order?") || (call.method === "POST" && call.url.endsWith("/v2/order"))), false);

    const cleared = await pending.call("POST", { action: "recover_order", confirmNoFill: true, phrase: "ORDER HERSTELLEN" });
    assert.equal(cleared.statusCode, 200);
    assert.equal(cleared.body.action.status, "cleared");
    assert.equal(pending.stored().live.pendingOrder, undefined);
    assert.ok(pending.stored().live.audit.some((entry) => entry.type === "order-recovery-cleared"));
  } finally { pending.restore(); }

  const buyState = { ...ready(), tradingMode: "live", cash: 0,
    position: { symbol: "BTC", allocation: 5, publishedAt: 1000, units: 0.0005, entry: 10000, stop: 9910, target: 10500 },
    live: { audit: [], position: null, trades: [], blocked: null,
      pendingOrder: { side: "buy", market: "BTC-EUR", symbol: "BTC", amountQuote: 5, operatorId: "ck-buy", orderId: "b0",
        status: "new", uncertain: false, amount: 5, createdAt: 1000, at: 1000 } } };
  const filled = harness(buyState, (method, url, init) => {
    if (method === "GET" && url.includes("/v2/order?")) return json({ orderId: "b0", status: "filled", filledAmount: "0.0005", filledAmountQuote: "5", feePaid: "0.01", feeCurrency: "EUR" });
    if (method === "POST" && url === "https://api.bitvavo.com/v2/order") return json({ orderId: "st9", status: "awaitingTrigger", triggerPrice: JSON.parse(init.body).triggerAmount });
    throw Error("unexpected Bitvavo call " + method + " " + url);
  });
  try {
    const recovered = await filled.call("POST", { action: "recover_order", phrase: "ORDER HERSTELLEN" });
    assert.equal(recovered.statusCode, 200);
    assert.equal(recovered.body.action.status, "recovered");
    const saved = filled.stored();
    assert.equal(saved.live.position.units, 0.0005);
    assert.equal(saved.live.pendingOrder, undefined);
    assert.equal(saved.live.stopOrder.orderId, "st9");
    const stop = filled.bitvavoCalls.find((call) => call.method === "POST");
    assert.equal(stop.body.orderType, "stopLoss");
    assert.equal(stop.body.amount, "0.0005");
    assert.equal(stop.body.triggerAmount, "9910");
    assert.ok(filled.bitvavoCalls.some((call) => call.method === "GET" && call.url.includes("/v2/order?")));
  } finally { filled.restore(); }

  // An uncertain flag with an existing order-id must still ask Bitvavo first.
  const uncertainWithId = { ...ready(), tradingMode: "live", cash: 0,
    position: { symbol: "BTC", allocation: 5, publishedAt: 1000, units: 0.0005, entry: 10000, stop: 9910, target: 10500 },
    live: { audit: [], position: null, trades: [], blocked: null,
    pendingOrder: { side: "buy", market: "BTC-EUR", symbol: "BTC", amountQuote: 5, operatorId: "ck-buy", orderId: "b7",
      status: "open", uncertain: true, amount: 5, createdAt: 1000, at: 1000 } } };
  const check = harness(uncertainWithId, (method, url, init) => {
    if (method === "GET" && url.includes("/v2/order?")) return json({ orderId: "b7", status: "filled", filledAmount: "0.0005", filledAmountQuote: "5", feePaid: "0.01", feeCurrency: "EUR" });
    if (method === "POST" && url === "https://api.bitvavo.com/v2/order") return json({ orderId: "st7", status: "awaitingTrigger", triggerPrice: JSON.parse(init.body).triggerAmount });
    throw Error("unexpected Bitvavo call " + method + " " + url);
  });
  try {
    const response = await check.call("POST", { action: "recover_order", confirmNoFill: true, phrase: "ORDER HERSTELLEN" });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.action.status, "recovered");
    assert.ok(check.bitvavoCalls.some((call) => call.method === "GET" && call.url.includes("/v2/order?")), "asks Bitvavo even with confirmNoFill");
    assert.equal(check.stored().live.position.units, 0.0005);
    assert.ok(check.stored().live.audit.some((entry) => entry.type === "order-recovery-cleared") === false);
  } finally { check.restore(); }
});

test("POST /api/mode live_limits requires the typed phrase, applies bounded limits and logs the owner action", async () => {
  const env = harness(ready(), (method, url) => {
    throw Error("unexpected Bitvavo call " + method + " " + url);
  });
  try {
    const missing = await env.call("POST", { action: "live_limits", maxOrderEur: 2 });
    assert.equal(missing.statusCode, 400);
    assert.equal(missing.body.error, "confirmation_required");
    assert.equal(missing.body.phrase, "GRENZEN WIJZIGEN");
    const invalid = await env.call("POST", { action: "live_limits", phrase: "GRENZEN WIJZIGEN", maxOrderEur: -1 });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.body.error, "invalid_limits");
    const saved = await env.call("POST", { action: "live_limits", phrase: "GRENZEN WIJZIGEN", maxOrderEur: "2", dailyLossEur: 1.5 });
    assert.equal(saved.statusCode, 200);
    assert.equal(saved.body.action.changed, true);
    assert.equal(saved.body.caps.maxOrderEur, 2);
    assert.equal(saved.body.caps.dailyLossEur, 1.5);
    assert.deepEqual(env.stored().live.limitOverride, { maxOrderEur: 2, dailyLossEur: 1.5 });
    assert.ok(env.stored().ownerActions.some((row) => row.action === "live_limits" && row.ok === true));
    const reset = await env.call("POST", { action: "live_limits", phrase: "GRENZEN WIJZIGEN", reset: true });
    assert.equal(reset.statusCode, 200);
    assert.equal(reset.body.action.changed, true);
    assert.equal(reset.body.caps.maxOrderEur, 25);
    assert.equal(env.stored().live.limitOverride, undefined);
  } finally { env.restore(); }
});

test("POST /api/mode notification_feedback stores alert quality and unlock rechecks the owner password without the ledger", async () => {
  const env = harness(ready(), (method, url) => { throw Error("unexpected Bitvavo call " + method + " " + url); });
  try {
    const bad = await env.call("POST", { action: "notification_feedback", kind: "scout_chance", feedback: "unknown" });
    assert.equal(bad.statusCode, 400);
    const ok = await env.call("POST", { action: "notification_feedback", kind: "scout_chance", feedback: "dismissed", notificationId: "n1" });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body.action.changed, true);
    assert.equal(env.stored().alertQuality.kinds.scout_chance.dismissed, 1);
    assert.equal(ok.body.alertQuality.totals.dismissed, 1);
    const before = env.stored();
    const wrong = await env.call("POST", { action: "unlock", password: "wrong" });
    assert.equal(wrong.statusCode, 403);
    assert.equal(wrong.body.action.ok, false);
    const right = await env.call("POST", { action: "unlock", password: "test" });
    assert.equal(right.statusCode, 200);
    assert.equal(right.body.action.ok, true);
    assert.deepEqual(env.stored(), before, "unlock does not touch the paper ledger");
  } finally { env.restore(); }
});

test("POST /api/mode test_alert reports no_channels or sends one test alert without touching the ledger", async () => {
  const env = harness(ready(), (method, url) => {
    if (url === "https://hooks.example.test/test-alert") return json({ ok: true });
    throw Error("unexpected call " + method + " " + url);
  });
  try {
    const none = await env.call("POST", { action: "test_alert" });
    assert.equal(none.statusCode, 200);
    assert.equal(none.body.action.status, "no_channels");
    assert.deepEqual(none.body.action.channels, { webhook: false, email: false, ntfy: false });
    assert.equal(env.bitvavoCalls.length, 0);

    process.env.ALERT_WEBHOOK_URL = "https://hooks.example.test/test-alert";
    const sent = await env.call("POST", { action: "test_alert" });
    assert.equal(sent.statusCode, 200);
    assert.equal(sent.body.action.status, "sent");
    assert.equal(sent.body.action.sent[0].channel, "webhook");
    assert.equal(sent.body.action.sent[0].attempts, 1);
    const hook = env.bitvavoCalls.find((call) => call.url === process.env.ALERT_WEBHOOK_URL);
    assert.equal(hook.method, "POST");
    assert.equal(hook.body.alerts[0].kind, "test_alert");
    assert.equal(env.stored().live, undefined, "the paper ledger is unchanged");
  } finally { env.restore(); }
});

test("POST /api/mode paper_protect repairs only a missing paper stop after confirmation", async () => {
  const base = { ...ready(), position: { symbol: "SOL", entry: 100, stop: 0, target: 105, allocation: 20,
    units: 0.2, openedAt: now - 1000, publishedAt: now - 1000, entryLow: 99.6 } };
  const env = harness(base, (method, url) => { throw Error("unexpected Bitvavo call " + method + " " + url); });
  try {
    const unconfirmed = await env.call("POST", { action: "paper_protect", symbol: "SOL", price: 101 });
    assert.equal(unconfirmed.statusCode, 400);
    assert.equal(unconfirmed.body.error, "confirmation_required");
    const done = await env.call("POST", { action: "paper_protect", confirm: true, symbol: "SOL", price: 101 });
    assert.equal(done.statusCode, 200);
    const stored = env.stored();
    assert.ok(stored.position.stop > 0 && stored.position.stop < 100);
    assert.equal(stored.position.target, 105);
    assert.ok(stored.events.some((event) => event.type === "stop-repaired"));
    assert.ok(stored.ownerActions.some((row) => row.action === "paper_protect" && row.ok === true));
    assert.equal(env.bitvavoCalls.some((call) => (call.method || "GET") !== "GET"), false,
      "paper stop repair only reads account status and never posts or cancels an order");
  } finally { env.restore(); }
});

test("POST /api/mode promote_trial refuses an unknown candidate and weekly_decision records only a valid choice", async () => {
  const env = harness(ready(), (method, url) => {
    if (url === "https://api.bitvavo.com/v2/balance") return json([{ symbol: "EUR", available: "55", inOrder: "0" }]);
    if (url === "https://api.bitvavo.com/v2/ordersOpen") return json([]);
    throw Error("unexpected Bitvavo call " + method + " " + url);
  });
  try {
    const refused = await env.call("POST", { action: "promote_trial", candidateId: "missing", confirm: true, phrase: "PROEFWINNAAR PROMOTEN" });
    assert.equal(refused.statusCode, 400);
    assert.equal(refused.body.error, "candidate_not_found");
    assert.equal(env.stored().promotionPlan, undefined);
    const bad = await env.call("POST", { action: "weekly_decision", choiceId: "herstel", option: "geen geldige optie" });
    assert.equal(bad.statusCode, 400);
    const ok = await env.call("POST", { action: "weekly_decision", choiceId: "herstel", option: "herstel_eerst", note: "controleer eerst" });
    assert.equal(ok.statusCode, 200);
    const review = env.stored().weeklyReview;
    assert.equal(review.decisions.length, 1);
    assert.equal(review.decisions[0].choiceId, "herstel");
    assert.equal(review.decisions[0].option, "herstel_eerst");
    assert.ok(env.stored().ownerActions.some((row) => row.action === "weekly_decision" && row.ok === true));
  } finally { env.restore(); }
});
