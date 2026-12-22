import test from "node:test";
import assert from "node:assert/strict";
import { ALERT_RETRY_DELAYS_MS, URGENT_KINDS, deliverAlerts } from "../lib/alert-delivery.js";
import { recordAlertDelivery, summarizeOpsHealth, ALERT_DEAD_LETTER_MAX } from "../lib/ops-health.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ENV = { ALERT_WEBHOOK_URL: "https://hooks.example.test/alert" };
const json = (status = 200) => ({ ok: status >= 200 && status < 300, status });
const item = (kind = "advice_action") => ({ id: `${kind}|${NOW}`, kind, tone: "positive", title: "Nieuw advies", text: "KOOP SOL", symbol: "SOL", at: NOW });

test("delivery retries a failing webhook with growing delays and reports the attempt count", async () => {
  assert.deepEqual([...ALERT_RETRY_DELAYS_MS], [0, 300, 900]);
  assert.ok(["advice_action", "trigger_hit", "test_alert"].every((kind) => URGENT_KINDS.includes(kind)));
  const sleeps = [];
  let calls = 0;
  const result = await deliverAlerts({ items: [item()], env: ENV, now: NOW,
    fetcher: async () => { calls += 1; return json(calls < 3 ? 503 : 200); },
    sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [300, 900]);
  assert.equal(result.sent.length, 1);
  assert.equal(result.sent[0].attempts, 3);
  assert.equal(result.failed.length, 0);
});

test("a permanently failing webhook becomes a bounded dead letter with its alerts", async () => {
  const sleeps = [];
  const result = await deliverAlerts({ items: [item("trigger_hit")], env: ENV, now: NOW,
    fetcher: async () => json(500), sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].attempts, 3);
  assert.equal(result.failed[0].error, "webhook_http_500");
  const recorded = recordAlertDelivery(null, result, [item("trigger_hit")], NOW);
  assert.equal(recorded.deadLetters.length, 1);
  assert.equal(recorded.deadLetters[0].attempts, 3);
  assert.equal(recorded.deadLetters[0].items[0].kind, "trigger_hit");
  const ops = summarizeOpsHealth({ ledger: { alertDelivery: recorded }, now: NOW + 1000 });
  assert.equal(ops.alerts.deadLetterCount, 1);
  assert.equal(ops.alerts.deadLetters[0].channel, "webhook");
  assert.equal(ops.alerts.status, "warning");
  assert.ok(ops.warnings.some((line) => /Meldingsaflevering/.test(line)));

  let state = recorded;
  for (let index = 0; index < 14; index++) {
    state = recordAlertDelivery(state, { channels: { webhook: true, email: false }, sent: [],
      failed: [{ channel: "webhook", count: 1, attempts: 3, ids: ["x"], error: "webhook_http_503" }] }, [item()], NOW + index + 1);
  }
  assert.equal(state.deadLetters.length, ALERT_DEAD_LETTER_MAX);
  assert.equal(summarizeOpsHealth({ ledger: { alertDelivery: state }, now: NOW + 100 }).alerts.deadLetters.length, 5);
  assert.ok(summarizeOpsHealth({ ledger: { alertDelivery: state }, now: NOW + 100 }).alerts.note);
});

test("missing channels report no_channels and test alerts are delivered when a channel exists", async () => {
  const none = await deliverAlerts({ items: [item("test_alert")], env: {}, now: NOW, fetcher: async () => { throw Error("must not fetch"); } });
  assert.equal(none.sent.length, 0);
  assert.equal(none.failed.length, 0);
  assert.equal(none.skipped.length, 1);
  const sent = await deliverAlerts({ items: [item("test_alert")], env: ENV, now: NOW, fetcher: async (url, init) => {
    assert.equal(url, ENV.ALERT_WEBHOOK_URL);
    assert.equal(JSON.parse(init.body).alerts[0].kind, "test_alert");
    return json(200);
  }, sleep: async () => {} });
  assert.equal(sent.sent[0].channel, "webhook");
  assert.equal(sent.sent[0].attempts, 1);
});
