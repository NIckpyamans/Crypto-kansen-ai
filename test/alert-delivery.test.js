import test from "node:test";
import assert from "node:assert/strict";
import {
  URGENT_KINDS, alertChannels, cronAlertItems, deliverAlerts, deliverCronAlerts
} from "../lib/alert-delivery.js";
import { schedulerDay } from "../lib/cadence.js";
import { initialLedger } from "../lib/paper.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const MIN = 60000, HOUR = 3600000;
const ENV = { ALERT_WEBHOOK_URL: "https://hooks.example.test/alert", RESEND_API_KEY: "re_test",
  ALERT_EMAIL_TO: "owner@example.test, extra@example.test", ALERT_EMAIL_FROM: "alerts@example.test" };
const json = (status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => ({}) });
const urgent = (kind = "planner_stale", extra = {}) => ({ id: `${kind}|${NOW}`, kind, tone: "negative",
  title: "Minuutplanner staat stil", text: "Laatste oproep is 20 min geleden.", symbol: null, at: NOW, ...extra });

test("channels stay off without configuration and enable only https webhooks and complete e-mail settings", () => {
  assert.deepEqual(alertChannels({}), { webhook: false, email: false, ntfy: false });
  assert.equal(alertChannels({ ALERT_WEBHOOK_URL: "http://insecure.example.test" }).webhook, false);
  assert.equal(alertChannels({ ALERT_WEBHOOK_URL: "https://hooks.example.test" }).webhook, true);
  assert.deepEqual(alertChannels({ RESEND_API_KEY: "k", ALERT_EMAIL_TO: "a@b.c" }), { webhook: false, email: false, ntfy: false });
  assert.equal(alertChannels(ENV).email, true);
  assert.equal(alertChannels({ NTFY_TOPIC: "mijn-telefoon" }).ntfy, true);
  assert.equal(alertChannels({ NTFY_TOPIC: "x" }).ntfy, false, "short ntfy topics are rejected");
  assert.ok(URGENT_KINDS.includes("regie_buy") && URGENT_KINDS.includes("regie_sell"));
  assert.ok(URGENT_KINDS.includes("live_stopped") && URGENT_KINDS.includes("daily_loss_near") && URGENT_KINDS.includes("strong_advice"));
  assert.ok(URGENT_KINDS.includes("paper_opened") && URGENT_KINDS.includes("paper_closed"));
});

test("without channels nothing is fetched and quiet notifications are never sent", async () => {
  let calls = 0;
  const none = await deliverAlerts({ items: [urgent()], env: {}, fetcher: async () => { calls += 1; return json(); }, now: NOW });
  assert.equal(calls, 0);
  assert.deepEqual(none.channels, { webhook: false, email: false, ntfy: false });
  assert.equal(none.sent.length, 0);
  assert.equal(none.skipped.length, 1);

  const quiet = [{ id: "dossier_status|1", kind: "dossier_status", tone: "warning", title: "Dossier", text: "Observatie", at: NOW }];
  const onlyQuiet = await deliverAlerts({ items: quiet, env: ENV, fetcher: async () => { calls += 1; return json(); }, now: NOW });
  assert.equal(calls, 0, "quiet updates stay in the archive and daily digest");
  assert.equal(onlyQuiet.skipped.length, 1);
});

test("webhook and e-mail are posted with only the urgent kinds and optional token", async () => {
  const calls = [];
  const items = [urgent(), { id: "dossier_status|1", kind: "dossier_status", title: "Rustig", text: "Mag niet mee", at: NOW }];
  const env = { ...ENV, ALERT_WEBHOOK_TOKEN: "secret-token" };
  const result = await deliverAlerts({ items, env, now: NOW, fetcher: async (url, init) => {
    calls.push({ url, init }); return json();
  } });
  assert.equal(calls.length, 2);
  const hook = calls.find((call) => call.url === env.ALERT_WEBHOOK_URL);
  assert.equal(hook.init.method, "POST");
  assert.equal(hook.init.headers.Authorization, "Bearer secret-token");
  const body = JSON.parse(hook.init.body);
  assert.equal(body.source, "crypto-kansen-ai");
  assert.equal(body.alerts.length, 1, "the quiet notification is not sent");
  assert.equal(body.alerts[0].kind, "planner_stale");
  const mail = calls.find((call) => call.url === "https://api.resend.com/emails");
  assert.equal(mail.init.headers.Authorization, "Bearer re_test");
  const mailBody = JSON.parse(mail.init.body);
  assert.deepEqual(mailBody.to, ["owner@example.test", "extra@example.test"]);
  assert.equal(mailBody.from, "alerts@example.test");
  assert.match(mailBody.subject, /1 melding/);
  assert.match(mailBody.text, /planner_stale/);
  assert.deepEqual(result.sent.map((row) => row.channel).sort(), ["email", "webhook"]);
  assert.equal(result.failed.length, 0);
});

test("ntfy sends a free phone push with high priority for a buy alert", async () => {
  const calls = [];
  const env = { NTFY_TOPIC: "mijn-telefoon-123", NTFY_SERVER: "https://ntfy.example.test" };
  const buy = urgent("regie_buy", { tone: "positive", title: "REGIE kocht fictief SOL/EUR", text: "Instap €100." });
  const result = await deliverAlerts({ items: [buy], env, now: NOW, fetcher: async (url, init) => {
    calls.push({ url, init }); return json();
  } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://ntfy.example.test/mijn-telefoon-123");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Priority, "high");
  assert.match(calls[0].init.body, /REGIE kocht fictief SOL\/EUR/);
  assert.match(calls[0].init.body, /Instap €100/);
  assert.deepEqual(result.sent.map((row) => row.channel), ["ntfy"]);
  assert.deepEqual(result.channels, { webhook: false, email: false, ntfy: true });
});

test("delivery failures are reported, not thrown, and the daily digest is bundled", async () => {
  const digest = { id: "daily_digest|markt|1", kind: "daily_digest", tone: "neutral", title: "Dagbericht · rustige update",
    text: "Vandaag 2 meldingen.", at: NOW };
  const failed = await deliverAlerts({ items: [urgent(), digest], env: ENV, now: NOW,
    fetcher: async () => json(503) });
  assert.equal(failed.sent.length, 0);
  assert.equal(failed.failed.length, 2);
  assert.ok(failed.failed.every((row) => /http_503/.test(row.error)));
  let threw = false;
  const network = await deliverAlerts({ items: [urgent()], env: { ALERT_WEBHOOK_URL: ENV.ALERT_WEBHOOK_URL }, now: NOW,
    fetcher: async () => { threw = true; throw Error("net down"); } });
  assert.equal(threw, true);
  assert.equal(network.failed[0].channel, "webhook");
  assert.match(network.failed[0].error, /net down/);
});

test("cron alerts detect planner outage, automatic stop, recovery pause, near daily loss and open position without stop", () => {
  const day = schedulerDay(NOW);
  const state = {
    cadence: { lastAt: NOW - 20 * MIN, streak: 0, alert: { reason: "scheduler_delivery_gaps" } },
    live: { blocked: { at: NOW - 2 * MIN, reason: "bitvavo_error_310", auto: true },
      pauseUntil: NOW + 4 * HOUR,
      trades: [{ day, pnlEur: -4.2, at: NOW - HOUR }],
      day: { day, baseEur: 50 }, position: null },
    position: { symbol: "SOL", entry: 100, stop: 120 }
  };
  const { items, alertState } = cronAlertItems(state, { env: {}, now: NOW });
  const kinds = items.map((item) => item.kind).sort();
  assert.deepEqual(kinds, ["daily_loss_near", "live_stopped", "open_without_stop", "planner_stale", "recovery_pause"]);
  assert.equal(items.find((item) => item.kind === "daily_loss_near").text.includes("84%"), true);
  assert.equal(items.find((item) => item.kind === "open_without_stop").symbol, "SOL");
  assert.equal(items.find((item) => item.kind === "live_stopped").at, NOW - 2 * MIN);
  assert.ok(Object.keys(alertState.last).length >= 5);
  const repeat = cronAlertItems({ ...state, alertState }, { env: {}, now: NOW + MIN });
  assert.equal(repeat.items.length, 0, "the same alerts are not repeated");
  assert.equal(cronAlertItems({ ...state, live: { ...state.live, blocked: { at: NOW, reason: "manual_stop", auto: false } } }, { env: {}, now: NOW })
    .items.some((item) => item.kind === "live_stopped"), false, "a manual stop is not an urgent external alert");
});

test("daily loss just under the stop threshold stays quiet, and old stop events are not replayed", () => {
  const day = schedulerDay(NOW);
  const state = { cadence: { lastAt: NOW, streak: 8 }, position: null,
    live: { blocked: { at: NOW - HOUR, reason: "bitvavo_error_310", auto: true }, trades: [{ day, pnlEur: -1, at: NOW - HOUR }],
      day: { day, baseEur: 50 } }, alertState: { last: { [`live_stopped|${NOW - HOUR}|bitvavo_error_310`]: NOW - HOUR }, updatedAt: NOW - HOUR } };
  const { items } = cronAlertItems(state, { env: { LIVE_DAILY_LOSS_EUR: "5" }, now: NOW });
  assert.equal(items.length, 0, "20% of a €5 cap is not near, and an already reported stop stays quiet");
  const near = cronAlertItems({ ...state, live: { ...state.live, trades: [{ day, pnlEur: -4.1, at: NOW - HOUR }] } },
    { env: { LIVE_DAILY_LOSS_EUR: "5" }, now: NOW });
  assert.equal(near.items[0].kind, "daily_loss_near");
  assert.equal(near.items[0].text.includes("82%"), true);
});

test("deliverCronAlerts keeps alertState only after delivery and never throws", async () => {
  const day = schedulerDay(NOW);
  const state = { ...initialLedger(), cadence: { lastAt: NOW, streak: 8 },
    position: { symbol: "SOL", entry: 100 }, live: { trades: [{ day, pnlEur: -4.5, at: NOW - HOUR }], day: { day, baseEur: 50 }, position: null } };
  const env = { ALERT_WEBHOOK_URL: ENV.ALERT_WEBHOOK_URL, LIVE_DAILY_LOSS_EUR: "5" };
  const seen = [];
  const ok = await deliverCronAlerts(state, { env, now: NOW, fetcher: async (url, init) => { seen.push(init); return json(); } });
  assert.equal(ok.items.length, 2);
  assert.equal(seen.length, 1);
  assert.ok(ok.state.alertState && Object.keys(ok.state.alertState.last).length === 2);
  assert.equal(state.alertState, undefined, "the input state is not mutated");
  const again = await deliverCronAlerts(ok.state, { env, now: NOW + MIN, fetcher: async () => { throw Error("offline"); } });
  assert.equal(again.items.length, 0);
  const failed = await deliverCronAlerts(state, { env, now: NOW, fetcher: async () => json(500) });
  assert.equal(failed.delivery.failed.length, 1);
  assert.equal(failed.state.alertState, undefined, "no state update when every channel fails");
  const noChannel = await deliverCronAlerts(state, { env: {}, now: NOW, fetcher: async () => { throw Error("must not fetch"); } });
  assert.equal(noChannel.delivery.failed.length, 0);
  assert.ok(noChannel.state.alertState, "skipped items without channels are marked as handled");
});
