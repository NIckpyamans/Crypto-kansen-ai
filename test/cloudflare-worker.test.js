import test from "node:test";
import assert from "node:assert/strict";
import { runCheck, sendAlert } from "../scheduler/cloudflare-worker/worker.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const healthy = (overrides = {}) => ({
  executionOk: true, status: "healthy", trusted: true, stopOk: true,
  cadence: { lastAt: NOW - 15000, ready: true },
  budget: { percent: 42, level: "ok" }, ...overrides
});
const env = { APP_URL: "https://crypto.example", CRON_SECRET: "secret" };

test("the Worker stays quiet on a healthy cron response", async () => {
  const result = await runCheck(env, { now: NOW, fetcher: async () => response(healthy()) });
  assert.equal(result.ok, true);
  assert.deepEqual(result.issues, []);
});

test("the Worker reports old heartbeat, failed cron, missing stop and an almost full budget", async () => {
  const stale = await runCheck(env, { now: NOW, fetcher: async () => response(healthy({ cadence: { lastAt: NOW - 10 * 60000 } })) });
  assert.ok(stale.issues.some((issue) => issue.code === "heartbeat_stale"));
  const untrusted = await runCheck(env, { now: NOW, fetcher: async () => response(healthy({ trusted: false })) });
  assert.ok(untrusted.issues.some((issue) => issue.code === "untrusted"));
  const failed = await runCheck(env, { now: NOW, fetcher: async () => response({ error: "paper_cron_failed", executionOk: false, status: "error" }) });
  assert.ok(failed.issues.some((issue) => issue.code === "execution_failed"));
  assert.ok(failed.issues.some((issue) => issue.code === "cron_error"));
  const stop = await runCheck(env, { now: NOW, fetcher: async () => response(healthy({ stopOk: false })) });
  assert.ok(stop.issues.some((issue) => issue.code === "stop_missing"));
  const budget = await runCheck(env, { now: NOW, fetcher: async () => response(healthy({ budget: { percent: 82, level: "warn" } })) });
  assert.ok(budget.issues.some((issue) => issue.code === "budget_warning"));
  const critical = await runCheck(env, { now: NOW, fetcher: async () => response(healthy({ budget: { percent: 96, level: "critical" } })) });
  assert.ok(critical.issues.some((issue) => issue.code === "budget_critical"));
});

test("the Worker alert posts the issue list to the configured webhook and stays silent without one", async () => {
  let posted = null;
  const fetcher = async (url, init) => {
    posted = { url, init, body: JSON.parse(init.body) };
    return response({ ok: true });
  };
  const result = await runCheck(env, { now: NOW, fetcher: async () => response(healthy({ stopOk: false })) });
  const sent = await sendAlert({ ...env, ALERT_WEBHOOK_URL: "https://hooks.example.test/alert" }, result, { now: NOW, fetcher });
  assert.equal(sent.sent, true);
  assert.equal(posted.url, "https://hooks.example.test/alert");
  assert.equal(posted.init.method, "POST");
  assert.equal(posted.body.issues[0].code, "stop_missing");
  assert.equal(posted.body.source, "crypto-kansen-ai-worker");
  const none = await sendAlert(env, result, { now: NOW, fetcher });
  assert.equal(none.sent, false);
  assert.equal(none.reason, "alert_channel_not_configured");
});

test("the Worker reports a scheduler conflict and can send alerts through ntfy", async () => {
  const conflict = await runCheck(env, { now: NOW, fetcher: async () => response({ status: "scheduler_conflict", executionOk: true, trusted: true }) });
  assert.ok(conflict.issues.some((issue) => issue.code === "scheduler_conflict"));
  let posted = null;
  const fetcher = async (url, init) => {
    posted = { url, init };
    return { ok: true, status: 200 };
  };
  const result = await runCheck(env, { now: NOW, fetcher: async () => response(healthy({ budget: { percent: 85, level: "warn" } })) });
  const sent = await sendAlert({ NTFY_TOPIC: "test-topic" }, result, { now: NOW, fetcher });
  assert.equal(sent.sent, true);
  assert.deepEqual(sent.channels, ["ntfy"]);
  assert.equal(posted.url, "https://ntfy.sh/test-topic");
  assert.match(String(posted.init.body), /80%|85%|budget/i);
  assert.equal(posted.init.headers.Priority, "high");
});

test("missing Worker configuration is an explicit issue instead of a silent success", async () => {
  const result = await runCheck({}, { now: NOW, fetcher: async () => { throw Error("no network expected"); } });
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.code === "missing_configuration"));
});
