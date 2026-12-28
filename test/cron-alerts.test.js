import test from "node:test";
import assert from "node:assert/strict";
import { initialLedger } from "../lib/paper.js";
import { cronAlertItems } from "../lib/alert-delivery.js";
import { schedulerDay } from "../lib/cadence.js";
import { decodeStoredJson, encodeStoredJson } from "../lib/store.js";
import { STATE_KEY, withCronFixture } from "./cron-harness.js";

const ALERT_ENV = { ALERT_WEBHOOK_URL: "https://hooks.example.test/alert", ALERT_WEBHOOK_TOKEN: "secret-token", LIVE_DAILY_LOSS_EUR: "5" };
const NOW = Date.parse("2026-12-28T12:00:00Z");
const CLEAR_ENV = ["RESEND_API_KEY", "ALERT_EMAIL_TO", "ALERT_EMAIL_FROM", "COINGECKO_DEMO_API_KEY"];

async function seededCron(options, fn) {
  const now = Date.now();
  const day = schedulerDay(now);
  const state = {
    ...initialLedger(), startedAt: now - 60000,
    live: {
      position: { symbol: "SOL", entry: 100, stop: 120 },
      trades: [{ day, pnlEur: -4.3, at: now - 3600000 }],
      day: { day, baseEur: 50 }
    }
  };
  const db = new Map([[STATE_KEY, encodeStoredJson(state)]]);
  return withCronFixture({ db, env: ALERT_ENV, clearEnv: CLEAR_ENV, ...options },
    (fixture) => fn({ ...fixture, now, day, db }));
}

test("the minute cron posts urgent alerts to the configured webhook and stores alertState", async () => {
  await seededCron({}, async ({ run, hookCalls, done, db, now, day }) => {
    const first = await run();
    assert.equal(first.code, 200);
    assert.equal(first.body.executionOk, true);
    assert.equal(first.body.trusted, true);
    assert.equal(first.body.mode, "paper");
    assert.equal(first.body.contextRefresh, "queued");
    assert.equal(hookCalls.length, 1);
    const init = hookCalls[0].options;
    assert.equal(init.method, "POST");
    assert.equal(init.headers.Authorization, "Bearer secret-token");
    const payload = JSON.parse(init.body);
    assert.equal(payload.source, "crypto-kansen-ai");
    assert.ok(Number.isFinite(payload.at));
    assert.deepEqual(payload.alerts.map((alert) => alert.kind).sort(), ["daily_loss_near", "open_without_stop"]);
    assert.equal(payload.alerts.find((alert) => alert.kind === "open_without_stop").symbol, "SOL");
    assert.match(payload.alerts.find((alert) => alert.kind === "daily_loss_near").text, /4,30/);
    const saved = decodeStoredJson(db.get(STATE_KEY));
    assert.equal(saved.alertState.version, 1);
    assert.ok(saved.alertState.last[`daily_loss_near|${day}`] > 0);
    assert.ok(saved.alertState.last["open_without_stop|SOL"] > 0);
    assert.ok(saved.cadence.lastAt >= now);
    await done();

    hookCalls.length = 0;
    const repeat = decodeStoredJson(db.get(STATE_KEY));
    delete repeat.lastCheck;
    db.set(STATE_KEY, encodeStoredJson(repeat));
    const second = await run();
    assert.equal(second.code, 200);
    assert.equal(second.body.executionOk, true);
    assert.equal(hookCalls.length, 0, "a stored alertState prevents the same alert from being sent twice");
  });
});

test("paperbot open and close events become immediate deduplicated alerts", () => {
  const state = { ...initialLedger(), events: [
    { type: "opened", at: NOW - 60000, symbol: "SOL", price: 101.25 },
    { type: "closed", at: NOW - 30000, symbol: "SOL", reason: "target", net: 4.2 },
    { type: "opened", at: NOW - 60 * 60000, symbol: "BTC", price: 40000 }
  ] };
  const first = cronAlertItems(state, { env: {}, now: NOW, preferences: null });
  const kinds = first.items.map((item) => item.kind);
  assert.deepEqual(kinds.sort(), ["paper_closed", "paper_opened"]);
  assert.match(first.items.find((item) => item.kind === "paper_opened").text, /Fictieve positie geopend/);
  assert.match(first.items.find((item) => item.kind === "paper_closed").text, /doel bereikt.*4,20/);
  const second = cronAlertItems({ ...state, alertState: first.alertState }, { env: {}, now: NOW + 60000, preferences: null });
  assert.equal(second.items.some((item) => ["paper_opened", "paper_closed"].includes(item.kind)), false);
});

test("a failing webhook never blocks the minute cron and keeps no delivered alertState", async () => {
  await seededCron({ webhookStatus: 500 }, async ({ run, hookCalls, db, now }) => {
    const result = await run();
    assert.equal(result.code, 200);
    assert.equal(result.body.executionOk, true);
    assert.equal(result.body.trusted, true);
    assert.equal(result.body.mode, "paper");
    assert.equal(hookCalls.length, 3, "the webhook is retried twice after the first failure");
    const saved = decodeStoredJson(db.get(STATE_KEY));
    assert.equal(saved.alertState, undefined, "failed delivery is retried instead of being marked as sent");
    assert.ok(saved.cadence.lastAt >= now, "the paper cycle still committed");
    assert.ok(saved.lastCheck && saved.lastCheck.checkedAt >= now);
  });
});
