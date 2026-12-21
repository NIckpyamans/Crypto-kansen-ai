import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import handler from "../api/signal.js";
import { initialLedger } from "../lib/paper.js";
import { assessSignal, authorizeSignal, canonicalJson, nextInbox, SIGNAL_SCHEMA_VERSION, verifyInbox } from "../lib/signal-intake.js";
import { DEFAULT_GOVERNOR } from "../lib/risk-rules.js";
import { budgetMock } from "./budget-mock.js";
import { decodeStoredJson, encodeStoredJson } from "../lib/store.js";

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const payload = (extra = {}) => ({
  schema_version: "1.0", event_id: "tv_20261221_001234", strategy: "breakout_v1", symbol: "BTC",
  timeframe: "15m", direction: "LONG", price: 90000, timestamp: new Date(NOW - 5000).toISOString(), ...extra
});
const json = (data) => ({ ok: true, json: async () => data });

test("a valid alert becomes a WATCH record, never an order", () => {
  const record = assessSignal(payload(), { now: NOW });
  assert.equal(record.status, "ACCEPTED");
  assert.equal(record.reason, "ok");
  assert.equal(record.action, "WATCH");
  assert.equal(record.schema_version, SIGNAL_SCHEMA_VERSION);
  assert.equal(record.latencyMs, 5000);
  assert.equal(record.eventAt, NOW - 5000);
  assert.equal(record.risk, null, "no ledger means no risk data, still no order");
});

test("schema, symbol, protection and freshness rules reject bad alerts with a reason code", () => {
  const check = (extra, reason, options = {}) => {
    const record = assessSignal(payload(extra), { now: NOW, ...options });
    assert.equal(record.status, "REJECTED", reason);
    assert.equal(record.reason, reason);
    assert.equal(record.action, "NO_ACTION");
  };
  check({ schema_version: "2.0" }, "unsupported_schema_version");
  check({ event_id: "ab" }, "invalid_event_id");
  check({ strategy: "breakout" }, "unversioned_strategy");
  check({ symbol: "XRP" }, "protected_symbol");
  check({ symbol: "ONDO" }, "protected_symbol");
  check({ symbol: "DOGE" }, "unsupported_symbol");
  check({ timeframe: "2h" }, "invalid_schema");
  check({ direction: "BUY" }, "invalid_schema");
  check({ price: -1 }, "invalid_price");
  check({ timestamp: "not-a-date" }, "invalid_timestamp");
  check({ timestamp: new Date(NOW - 10 * 60000).toISOString() }, "stale_signal");
  check({ timestamp: new Date(NOW + 120000).toISOString() }, "future_timestamp");
  assert.equal(assessSignal(null, { now: NOW }).reason, "invalid_schema");
  // Empty or missing fields fail cleanly instead of throwing.
  assert.equal(assessSignal({}, { now: NOW }).status, "REJECTED");
  // Whitelisted lowercase symbols are normalised.
  assert.equal(assessSignal(payload({ symbol: "eth" }), { now: NOW }).status, "ACCEPTED");
});

test("the risk governor blocks an alert when the paper register is at a limit", () => {
  const open = assessSignal(payload(), { now: NOW, ledger: initialLedger(), governor: DEFAULT_GOVERNOR });
  assert.equal(open.status, "ACCEPTED");
  assert.equal(open.risk.allowed, true);
  const busy = { ...initialLedger(), position: { symbol: "BTC" } };
  const blocked = assessSignal(payload(), { now: NOW, ledger: busy, governor: DEFAULT_GOVERNOR });
  assert.equal(blocked.status, "REJECTED");
  assert.equal(blocked.reason, "max_positions");
  assert.equal(blocked.action, "NO_ACTION");
  const losing = { ...initialLedger(), realized: -0.4, events: [{ type: "closed", at: NOW - 1000, net: -0.4 }] };
  assert.equal(assessSignal(payload(), { now: NOW, ledger: losing, governor: DEFAULT_GOVERNOR }).reason, "daily_loss_limit");
});

test("webhook proofs accept bearer, HMAC over the canonical body and a query token", () => {
  const body = payload();
  const raw = canonicalJson(body);
  assert.equal(raw, canonicalJson({ timestamp: body.timestamp, price: 90000, schema_version: "1.0", event_id: body.event_id, strategy: body.strategy, symbol: body.symbol, timeframe: body.timeframe, direction: body.direction }));
  const hmac = createHmac("sha256", "s3cret").update(raw).digest("hex");
  assert.equal(authorizeSignal({ headers: { authorization: "Bearer s3cret" } }, raw, "s3cret").ok, true);
  assert.equal(authorizeSignal({ headers: { "x-signature": `sha256=${hmac}` } }, raw, "s3cret").ok, true);
  assert.equal(authorizeSignal({ headers: { "x-signature": "sha256=" + "0".repeat(64) } }, raw, "s3cret").ok, false);
  assert.equal(authorizeSignal({ headers: { authorization: "Bearer wrong" } }, raw, "s3cret").ok, false);
  assert.equal(authorizeSignal({ headers: {}, url: "/api/signal?token=s3cret" }, raw, "s3cret").ok, true);
  assert.equal(authorizeSignal({ headers: {}, url: "/api/signal?token=wrong" }, raw, "s3cret").ok, false);
  const missing = authorizeSignal({ headers: {} }, raw, undefined);
  assert.deepEqual(missing, { ok: false, status: 503, error: "webhook_secret_missing" });
});

test("duplicate deliveries are ignored and the inbox stays bounded", () => {
  const record = assessSignal(payload(), { now: NOW });
  const first = nextInbox(null, record, NOW);
  assert.equal(first.duplicate, false);
  assert.equal(first.inbox.signals.length, 1);
  assert.deepEqual(first.inbox.seen, ["tv_20261221_001234"]);
  const again = nextInbox(first.inbox, record, NOW + 1000);
  assert.equal(again.duplicate, true);
  assert.equal(again.duplicateRecord.reason, "duplicate_event");
  assert.equal(again.inbox.signals.length, 1);
  let inbox = first.inbox;
  for (let i = 0; i < 35; i++) {
    inbox = nextInbox(inbox, assessSignal(payload({ event_id: `tv_20261221_${String(i).padStart(6, "0")}` }), { now: NOW }), NOW).inbox;
  }
  assert.equal(inbox.signals.length, 30);
  assert.equal(inbox.seen.length, 36);
});

test("the signal route stores accepted alerts, refuses bad auth and never touches orders", async () => {
  const original = { fetch: globalThis.fetch, env: { ...process.env } };
  const db = new Map();
  Object.assign(process.env, {
    UPSTASH_REDIS_REST_URL: "https://redis.test", UPSTASH_REDIS_REST_TOKEN: "test",
    SIGNAL_WEBHOOK_SECRET: "webhook-secret", APP_USER: "nick",
    APP_PASSWORD_HASH: createHash("sha256").update("crypto-kansen-ai:test").digest("hex")
  });
  const network = [];
  globalThis.fetch = async (url, init = {}) => {
    network.push(url);
    if (url !== "https://redis.test") throw Error("unexpected network " + url);
    const parts = JSON.parse(init.body);
    const budget = budgetMock(parts, db);
    if (budget) return json(budget);
    const [op, key, value] = parts;
    if (op === "SET") { db.set(key, value); return json({ result: "OK" }); }
    if (op === "GET") return json({ result: db.get(key) ?? null });
    throw Error("unexpected redis op " + op);
  };
  const auth = "Basic " + Buffer.from("nick:test").toString("base64");
  const call = async (method, { body, headers = {}, url = "/api/signal" } = {}) => {
    const response = {
      statusCode: 200, headers: {}, body: null,
      setHeader(name, value) { this.headers[name] = value; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
      end(text) { this.body = text; return this; }
    };
    await handler({ method, headers, body, url }, response);
    return response;
  };
  const inboxKey = "crypto-kansen-ai:sources:v1:signals-inbox";
  const storedInbox = () => decodeStoredJson(db.get(inboxKey));
  try {
    // GET needs the owner login; POST needs the webhook secret.
    assert.equal((await call("GET")).statusCode, 401);
    assert.equal((await call("POST", { body: payload() })).statusCode, 401);
    const fresh = payload({ timestamp: new Date().toISOString(), event_id: "tv_20261221_120000" });
    const hmac = "sha256=" + createHmac("sha256", "webhook-secret").update(canonicalJson(fresh)).digest("hex");
    const accepted = await call("POST", { body: fresh, headers: { "x-signature": hmac } });
    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body.accepted, true);
    assert.equal(accepted.body.record.action, "WATCH");
    assert.equal(storedInbox().signals.length, 1);

    // Same event again: acknowledged, not stored twice.
    const again = await call("POST", { body: fresh, headers: { authorization: "Bearer webhook-secret" } });
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.record.reason, "duplicate_event");
    assert.equal(storedInbox().signals.length, 1);

    // Token in the URL for senders that cannot set headers; stale alert is refused by rule.
    const stale = payload({ event_id: "tv_20261221_stale1", timestamp: new Date(Date.now() - 10 * 60000).toISOString() });
    const refused = await call("POST", { body: stale, url: "/api/signal?token=webhook-secret" });
    assert.equal(refused.statusCode, 200);
    assert.equal(refused.body.accepted, false);
    assert.equal(refused.body.record.reason, "stale_signal");
    assert.equal(storedInbox().signals.length, 2, "rejected alerts are logged, not treated as accepted");

    // TradingView can only put a token inside the alert message; it must never be stored or echoed.
    const bodyToken = payload({ event_id: "tv_20261221_bodytok", token: "webhook-secret", timestamp: new Date().toISOString() });
    const viaBody = await call("POST", { body: bodyToken });
    assert.equal(viaBody.statusCode, 200);
    assert.equal(viaBody.body.accepted, true);
    assert.ok(!JSON.stringify(viaBody.body).includes("webhook-secret"));
    assert.ok(!JSON.stringify(storedInbox()).includes("webhook-secret"));
    assert.equal(storedInbox().signals.length, 3);
    const wrongToken = payload({ event_id: "tv_20261221_badtok1", token: "wrong-secret" });
    assert.equal((await call("POST", { body: wrongToken })).statusCode, 401);

    const big = await call("POST", { body: { ...fresh, pad: "x".repeat(5000) }, headers: { authorization: "Bearer webhook-secret" } });
    assert.equal(big.statusCode, 413);

    const view = await call("GET", { headers: { authorization: auth } });
    assert.equal(view.statusCode, 200);
    assert.equal(view.body.configured, true);
    assert.equal(view.body.inbox.signals.length, 3);
    assert.equal(view.body.governor.allowed, true);
    assert.ok(view.body.signals === undefined);

    // No Bitvavo, no order and no paper-state key was touched.
    assert.ok(network.every((url) => url === "https://redis.test"));
    const storedPaper = db.get("crypto-kansen-ai:paper-state:v2");
    assert.equal(storedPaper, undefined);

    delete process.env.SIGNAL_WEBHOOK_SECRET;
    assert.equal((await call("POST", { body: fresh, headers: { authorization: "Bearer webhook-secret" } })).statusCode, 503);
  } finally {
    globalThis.fetch = original.fetch;
    for (const key of Object.keys(process.env)) if (!(key in original.env)) delete process.env[key];
    Object.assign(process.env, original.env);
  }
});

// Guard: the paper state key must stay untouched even when a test seeds one.
test("unknown fields are refused and the inbox is a verifiable hash chain", () => {
  const smuggled = assessSignal(payload({ override_risk: true, approved: true }), { now: NOW });
  assert.equal(smuggled.status, "REJECTED");
  assert.equal(smuggled.reason, "unknown_field");
  assert.equal(smuggled.action, "NO_ACTION");
  assert.deepEqual(smuggled.unknownFields, ["override_risk", "approved"]);

  let inbox = null;
  for (let i = 0; i < 3; i++) {
    inbox = nextInbox(inbox, assessSignal(payload({ event_id: `tv_20261221_chain0${i}` }), { now: NOW }), NOW).inbox;
  }
  assert.deepEqual(inbox.signals.map((row) => row.seq), [1, 2, 3]);
  assert.equal(inbox.signals[0].prevHash, "GENESIS");
  assert.equal(inbox.signals[1].prevHash, inbox.signals[0].hash);
  assert.match(inbox.signals[2].hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(verifyInbox(inbox), { ok: true, entries: 3, brokenAt: null });

  const tampered = structuredClone(inbox);
  tampered.signals[1].price = 1;
  assert.deepEqual(verifyInbox(tampered), { ok: false, entries: 3, brokenAt: 2 });
  const swapped = structuredClone(inbox);
  [swapped.signals[0], swapped.signals[2]] = [swapped.signals[2], swapped.signals[0]];
  assert.equal(verifyInbox(swapped).ok, false);
  const removed = structuredClone(inbox);
  removed.signals.splice(1, 1);
  assert.equal(verifyInbox(removed).ok, false);
  // An earlier inbox without hashes is upgraded, not rejected.
  const legacy = { version: 1, updatedAt: null, seen: [], signals: [{ event_id: "old_one", status: "ACCEPTED" }] };
  const upgraded = nextInbox(legacy, assessSignal(payload({ event_id: "tv_20261221_legacy" }), { now: NOW }), NOW).inbox;
  assert.deepEqual(verifyInbox(upgraded), { ok: true, entries: 2, brokenAt: null });
  assert.equal(upgraded.signals.length, 2);
});

test("the signal route leaves an existing paper ledger byte-for-byte unchanged", async () => {
  const original = { fetch: globalThis.fetch, env: { ...process.env } };
  const key = "crypto-kansen-ai:paper-state:v2";
  const before = encodeStoredJson({ ...initialLedger(), realized: 0.02 });
  const db = new Map([[key, before]]);
  Object.assign(process.env, { UPSTASH_REDIS_REST_URL: "https://redis.test", UPSTASH_REDIS_REST_TOKEN: "test", SIGNAL_WEBHOOK_SECRET: "webhook-secret" });
  globalThis.fetch = async (url, init = {}) => {
    const parts = JSON.parse(init.body);
    const budget = budgetMock(parts, db);
    if (budget) return json(budget);
    if (parts[0] === "SET") { db.set(parts[1], parts[2]); return json({ result: "OK" }); }
    throw Error("unexpected redis op " + parts[0]);
  };
  try {
    const response = { statusCode: 200, headers: {}, body: null, setHeader() {}, status(code) { this.statusCode = code; return this; }, json(p) { this.body = p; return this; } };
    await handler({ method: "POST", headers: { authorization: "Bearer webhook-secret" }, body: payload({ timestamp: new Date().toISOString() }), url: "/api/signal" }, response);
    assert.equal(response.body.accepted, true);
    assert.equal(db.get(key), before);
  } finally {
    globalThis.fetch = original.fetch;
    for (const name of Object.keys(process.env)) if (!(name in original.env)) delete process.env[name];
    Object.assign(process.env, original.env);
  }
});
