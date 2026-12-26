import test from "node:test";
import assert from "node:assert/strict";
import { buildBackup, verifyBackup } from "../lib/backup.js";
import { backupHandler } from "../lib/backup-endpoint.js";
import { budgetMock } from "./budget-mock.js";
import { initialLedger } from "../lib/paper.js";
import { scanBudgetDecision } from "../lib/budget-guard.js";
import { STORAGE_LIMITS } from "../lib/storage-budget.js";
import { buildFairComparison, buildStrategyLeaderboard, buildValidationSummary, PRIMARY_TEST } from "../lib/strategy-leaderboard.js";
import { buildRuleSnapshot, summarizeRuleVersions, updateRuleVersions } from "../lib/rule-versions.js";
import { buildWatch, runMinuteWatch, withWatchConfirmations } from "../lib/minute-check.js";
import { krakenQuoteFor } from "../lib/kraken.js";
import { updateRegiePortfolio, regieBookSymbols } from "../lib/regie-portfolio.js";
import { auditOrderJournal } from "../lib/order-journal-audit.js";
import { updateBackgroundRegie } from "../lib/regie-background.js";
import { watchdogBrief } from "../lib/independent-watchdog.js";
import { summarizeOpsHealth } from "../lib/ops-health.js";
import { cronAlertItems } from "../lib/alert-delivery.js";
import { WEEKLY_HEALTH_CRON, sendHealthy } from "../scheduler/cloudflare-worker/worker.js";
import worker from "../scheduler/cloudflare-worker/worker.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const HOUR = 3600000;
const quote = (bid, ask) => new Map([["SOL", { symbol: "SOL", bid, ask, mid: (bid + ask) / 2, stale: false }]]);
const buyAdvice = () => ({ verdict: "KOOP", symbol: "SOL",
  buyAdvices: [{ advice: "KOOP", symbol: "SOL", score: 72, levels: { stop: 99, target: 105 } }], sellAdvices: [] });

test("the daily backup verifies the register and REGIE in memory and detects tampering", () => {
  const opened = updateRegiePortfolio(null, { advice: buyAdvice(), quotes: quote(99.9, 100), now: NOW,
    adviceSource: "berekend" }).portfolio;
  const ledger = { ...initialLedger(), startedAt: NOW - HOUR, cash: 42.5,
    events: [{ type: "closed", at: NOW - 1000, net: 0.2, symbol: "BTC" }] };
  const backup = buildBackup({ ledger, regiePortfolio: opened, now: NOW });
  const proof = verifyBackup(backup, { now: NOW + 1000 });
  assert.equal(proof.ok, true);
  assert.equal(proof.summary.ledger.cash, 42.5);
  assert.equal(proof.summary.regie.trades, 0);
  assert.deepEqual(proof.summary.regie.positions, ["SOL"]);
  assert.equal(proof.checks.every((check) => check.ok), true);
  const tampered = { ...backup, ledger: { ...backup.ledger, cash: 999 } };
  const bad = verifyBackup(tampered, { now: NOW });
  assert.equal(bad.ok, false);
  assert.equal(bad.checks.find((check) => check.name === "digest").ok, false);
  const ops = summarizeOpsHealth({ ledger: { backup: { day: "2026-12-22", ok: false, error: "backup_verify_failed" } }, now: NOW });
  assert.equal(ops.backup.ok, false);
  assert.equal(ops.ok, false);
  assert.match(ops.warnings.join(" "), /reservekopie/i);
});

test("the secured backup endpoint returns a restorable snapshot for the cron secret", async () => {
  const original = { fetch: globalThis.fetch, secret: process.env.CRON_SECRET,
    url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN };
  process.env.CRON_SECRET = "test";
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test";
  const state = { ...initialLedger(), startedAt: NOW - HOUR, cash: 44 };
  const regie = { version: 1, initialCash: 50, cash: 50, realized: 0, wins: 0, losses: 0,
    positions: [], trades: [], actions: [], pendingAlerts: [] };
  const db = new Map([
    ["crypto-kansen-ai:paper-state:v2", JSON.stringify(state)],
    ["crypto-kansen-ai:sources:v1:regie-portfolio", JSON.stringify(regie)]
  ]);
  const budgetScripts = [];
  globalThis.fetch = async (url, init) => {
    const parts = JSON.parse(init.body);
    const result = budgetMock(parts, db);
    if (!result) throw Error(`unexpected command ${parts[0]}`);
    if (String(parts[1]).includes("-- storage-budget-v2")) budgetScripts.push(parts[1]);
    return { ok: true, status: 200, json: async () => result };
  };
  let code = null, body = null;
  const response = { status(n) { code = n; return this; }, json(data) { body = data; return this; }, setHeader() { return this; } };
  try {
    await backupHandler({ method: "GET", headers: { authorization: "Bearer test" },
      url: "https://local.test/api/status?action=backup" }, response);
    assert.equal(code, 200);
    assert.equal(body.ledger.cash, 44);
    assert.equal(verifyBackup(body).ok, true);
    assert.equal(budgetScripts.length, 2);
    assert.equal(budgetScripts.every((script) => script.includes("meter['paper']")), true);
  } finally {
    globalThis.fetch = original.fetch;
    for (const [name, value] of [["CRON_SECRET", original.secret], ["UPSTASH_REDIS_REST_URL", original.url], ["UPSTASH_REDIS_REST_TOKEN", original.token]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("stale or oversized coin dossiers raise an alert and a desk warning", () => {
  const stale = cronAlertItems({ coinDossiers: { updatedAt: NOW - 40 * 60000, items: {} } }, { now: NOW });
  assert.ok(stale.items.some((item) => item.kind === "dossier_stale"));
  const huge = cronAlertItems({ coinDossiers: { updatedAt: NOW - 1000, items: {}, padding: "x".repeat(200000) } }, { now: NOW });
  assert.ok(huge.items.some((item) => item.kind === "dossier_size"));
  const calm = cronAlertItems({ coinDossiers: { updatedAt: NOW - 1000, items: {} } }, { now: NOW });
  assert.equal(calm.items.some((item) => item.kind.startsWith("dossier_")), false);
});

test("the selective savings mode allows a compact scan under pressure but protects the reserve and hard limit", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const budget = (bytes, commands) => ({ day: "2026-12-22", lane: "paper", bytes, commands,
    limitBytes: STORAGE_LIMITS.paper.bytes, limitCommands: STORAGE_LIMITS.paper.commands });
  const sparse = scanBudgetDecision({ budget: budget(STORAGE_LIMITS.paper.bytes - 14660000, 8385), now, urgent: false });
  assert.equal(sparse.ok, true);
  assert.equal(sparse.mode, "sparse");
  assert.equal(sparse.reason, "paper_budget_sparse");
  const full = scanBudgetDecision({ budget: budget(10000000, 1000), now, urgent: false });
  assert.equal(full.mode, "full");
  const reserve = scanBudgetDecision({ budget: budget(STORAGE_LIMITS.paper.bytes - 30000000, 13495), now, urgent: false });
  assert.equal(reserve.ok, false);
  assert.equal(reserve.reason, "paper_budget_hard_limit");
  const tight = scanBudgetDecision({ budget: budget(STORAGE_LIMITS.paper.bytes - 1000000, 12000), now: Date.parse("2026-12-22T23:50:00Z"), urgent: false });
  assert.equal(tight.ok, false);
  assert.equal(tight.reason, "paper_budget_reserve");
  assert.equal(scanBudgetDecision({ budget: budget(STORAGE_LIMITS.paper.bytes - 14660000, 8385), now, urgent: true }).mode, "full");
});

test("fair comparison uses one common period, names the advice source and only counts fixed proof candidates", () => {
  const paperTrades = [
    { net: 0.5, openedAt: NOW - 20 * HOUR, closedAt: NOW - 19 * HOUR, symbol: "BTC" },
    { net: 1.0, openedAt: NOW - 5 * HOUR, closedAt: NOW - 4 * HOUR, symbol: "SOL" }
  ];
  const regieTrades = [
    { net: 2.0, openedAt: NOW - 6 * HOUR, closedAt: NOW - 5 * HOUR, symbol: "ETH", adviceSource: "desk" },
    { net: -0.5, openedAt: NOW - 5 * HOUR, closedAt: NOW - 4 * HOUR, symbol: "ADA", adviceSource: "berekend" },
    { net: 0.9, openedAt: NOW - 3 * HOUR, closedAt: NOW - 2 * HOUR, symbol: "SOL", adviceSource: "desk" }
  ];
  const fair = buildFairComparison({ paperTrades, regieTrades, paperStartedAt: NOW - 24 * HOUR,
    regieStartedAt: NOW - 10 * HOUR, initialCash: 50, now: NOW });
  assert.equal(fair.comparable, true);
  assert.equal(fair.commonFrom, NOW - 10 * HOUR);
  assert.equal(fair.paper.trades, 1);
  assert.equal(fair.paper.netPnl, 1);
  assert.equal(fair.regie.trades, 3);
  assert.equal(fair.regie.netPnl, 2.4);
  assert.equal(fair.regie.roiPct, 4.8);
  assert.equal(fair.winner, "REGIE-proef");
  assert.deepEqual(fair.adviceSources.find((row) => row.id === "regie").byOrigin, { desk: 2, berekend: 1 });
  assert.match(fair.timing.note, /dezelfde periode|alleen vergeleken/i);
  const incomplete = buildFairComparison({ paperTrades: [{ net: 1 }], regieTrades: [{ net: 2 }], now: NOW });
  assert.equal(incomplete.comparable, false);
  assert.equal(incomplete.timingComplete, false);

  const trades = Array.from({ length: 30 }, (_, i) => ({ net: i % 4 === 0 ? -0.1 : 0.5, stressCost: 0.12 }));
  const board = buildStrategyLeaderboard({
    paper: { initialCash: 50, equity: 61, netPnl: 11, roiPct: 22, trades, wins: 22, losses: 8 },
    regie: { initialCash: 50, equity: 49, netPnl: -1, roiPct: -2, trades: Array.from({ length: 10 }, () => ({ net: -0.1, stressCost: 0.1 })) },
    shadows: { items: [{ id: "proef", name: "Proef A", initialCash: 50, equity: 52, netPnl: 2, roiPct: 4, trades: [], wins: 0, losses: 0 }] },
    benchmarks: { btcPct: 20, basketPct: 2 }, startedAt: NOW - 30 * 24 * HOUR, now: NOW
  });
  const validation = buildValidationSummary({ leaderboard: board, startedAt: NOW - 30 * 24 * HOUR,
    ruleVersions: { since: NOW - 31 * 24 * HOUR, changedSincePinned: false }, now: NOW });
  assert.equal(validation.primaryTest.id, PRIMARY_TEST.id);
  const paper = validation.items.find((row) => row.id === "paperbot");
  assert.equal(paper.passed, true, "only the fixed primary test gates proof");
  assert.ok(paper.attention.some((line) => /BTC/.test(line)), "losing to BTC is shown as attention, not a second test");
  assert.equal(validation.items.some((row) => row.id === "shadow-proef"), false);
  assert.equal(validation.exploratory.some((row) => row.id === "shadow-proef" && row.evidenceRole === "verkennend"), true);
  assert.equal(board.ranking.find((row) => row.id === "shadow-proef").evidenceRole, "verkennend");
  assert.equal(board.ranking.find((row) => row.id === "paperbot").evidenceRole, "bevestigend");
});

test("the fixed primary test is part of the pinned rule version", () => {
  const snapshot = buildRuleSnapshot();
  assert.equal(snapshot.validation.primaryTestId, PRIMARY_TEST.id);
  const first = updateRuleVersions(null, NOW);
  const second = updateRuleVersions(first.ruleVersions, NOW + 1000);
  assert.equal(second.changed, false);
  const summary = summarizeRuleVersions(first.ruleVersions, NOW + 2000);
  assert.equal(summary.validation.primaryTestId, PRIMARY_TEST.id);
  assert.equal(summary.changedSincePinned, false);
});

test("REGIE uses the existing order book fill model for entries and exits and keeps partial fills", () => {
  const book = { asks: [[99.9, 0.2], [100.2, 0.6]], bids: [[100.8, 0.2], [100.4, 1]] };
  const opened = updateRegiePortfolio(null, { advice: buyAdvice(), quotes: quote(99.9, 100), now: NOW,
    orderBooks: new Map([["SOL", book]]), adviceSource: "berekend" });
  assert.equal(opened.opened, true);
  const position = opened.portfolio.positions[0];
  assert.equal(position.fillSource, "orderboek");
  assert.ok(position.entry > 100, "average fill price includes the second ask level");
  assert.ok(position.slippagePct > 0);
  assert.equal(position.levelsConsumed, 2);
  assert.equal(position.adviceSource, "berekend");
  assert.ok(position.allocation <= 50 + 1e-6);
  assert.equal(regieBookSymbols(opened.portfolio, { buyAdvices: [{ advice: "KOOP", symbol: "ETH" }] }).includes("ETH"), true);

  const closed = updateRegiePortfolio(opened.portfolio, { advice: { buyAdvices: [], sellAdvices: [{ symbol: "SOL", advice: "VERKOOP" }] },
    quotes: quote(101, 101.1), now: NOW + 60000, orderBooks: new Map([["SOL", book]]) });
  assert.equal(closed.closed, true);
  const trade = closed.closedTrades[0];
  assert.equal(trade.fillSource, "orderboek");
  assert.ok(trade.exit < 101, "exit walks the bid levels below the quote");
  assert.equal(trade.adviceSource, "berekend");
  assert.equal(closed.portfolio.positions.length, 0);

  const openedQuote = updateRegiePortfolio(null, { advice: buyAdvice(), quotes: quote(99.9, 100), now: NOW }).portfolio;
  const partialBook = { bids: [[100.8, 0.2]] };
  const partial = updateRegiePortfolio(openedQuote, { advice: { buyAdvices: [], sellAdvices: [{ symbol: "SOL", advice: "VERKOOP" }] },
    quotes: quote(101, 101.1), now: NOW + 60000, orderBooks: new Map([["SOL", partialBook]]) });
  assert.equal(partial.closed, true);
  assert.equal(partial.closedTrades.length, 1);
  assert.equal(partial.closedTrades[0].fillSource, "orderboek");
  assert.ok(partial.closedTrades[0].units < openedQuote.positions[0].units);
  assert.equal(partial.portfolio.positions.length, 1, "the unfilled remainder stays open");
  assert.ok(partial.portfolio.positions[0].units > 0 && partial.portfolio.positions[0].allocation > 0);
});

test("a stop or target trigger is confirmed by Kraken or by a second minute measurement", async () => {
  const watch = buildWatch({ position: { symbol: "BTC", stop: 99, target: 105, openedAt: NOW - 1000 } });
  const fetcher = async (url) => {
    assert.ok(String(url).endsWith("/ticker/24h"));
    return { ok: true, status: 200, json: async () => [{ market: "BTC-EUR", bid: "98", ask: "98.1", timestamp: NOW }] };
  };
  const direct = await runMinuteWatch({ watch, now: NOW, fetcher, confirmExits: true,
    krakenQuote: async () => ({ bid: 98, ask: 98.1 }) });
  assert.equal(direct.trigger, "stop");
  assert.equal(direct.confirmedBy, "kraken");
  assert.equal(direct.check.confirmedBy, "kraken");

  const pending = await runMinuteWatch({ watch, now: NOW, fetcher, confirmExits: true, krakenQuote: async () => null });
  assert.equal(pending.trigger, null);
  assert.equal(pending.pendingTrigger, "stop");
  assert.equal(pending.check.status, "confirming");
  assert.ok(pending.confirmations["stop|BTC"]);
  const watchWithPending = withWatchConfirmations(watch, pending.confirmations);
  assert.ok(watchWithPending.confirmations["stop|BTC"]);
  let krakenCalls = 0;
  const second = await runMinuteWatch({ watch: watchWithPending, now: NOW + 60000, fetcher, confirmExits: true,
    krakenQuote: async () => { krakenCalls += 1; return null; } });
  assert.equal(second.trigger, "stop");
  assert.equal(second.confirmedBy, "tweede_meting");
  assert.equal(krakenCalls, 0, "a second measurement confirms without another Kraken call");
  const stale = await runMinuteWatch({ watch: watchWithPending, now: NOW + 180000, fetcher, confirmExits: true,
    krakenQuote: async () => null });
  assert.equal(stale.trigger, null, "an old confirmation does not count forever");

  const contradicted = await runMinuteWatch({ watch, now: NOW, fetcher, confirmExits: true,
    krakenQuote: async () => ({ bid: 100, ask: 100.1 }) });
  assert.equal(contradicted.trigger, null);
  assert.equal(contradicted.check.status, "confirming");
  const recoveredFetch = async () => ({ ok: true, status: 200,
    json: async () => [{ market: "BTC-EUR", bid: "100", ask: "100.1", timestamp: NOW }] });
  const recovered = await runMinuteWatch({ watch: withWatchConfirmations(watch, contradicted.confirmations),
    now: NOW + 60000, fetcher: recoveredFetch, confirmExits: true, krakenQuote: async () => null });
  assert.equal(recovered.trigger, null);
  assert.deepEqual(recovered.confirmations, {});
  assert.equal(krakenQuoteFor("BTC", { XXBTZEUR: { wsname: "XBT/EUR", altname: "XBTEUR", status: "online" } },
    { XXBTZEUR: { b: ["98"], a: ["98.1"] } }).bid, 98);
});

test("the watchdog exit offers a small protected brief and the ops view shows backup and alarm state", () => {
  const state = { cadence: { lastAt: NOW - 15000, streak: 8, ready: true }, lastCheck: { ok: true },
    storageBudget: { bytes: 50, limitBytes: 200 },
    alertDelivery: { channels: { ntfy: true }, consecutiveFailures: 0, lastSuccessAt: NOW - 1000 },
    regieBackground: { at: NOW - 1000, ok: true, pending: 0, failed: 0 },
    backup: { day: "2026-12-22", ok: true, at: NOW - 7200000 } };
  const brief = watchdogBrief(state, NOW);
  assert.equal(brief.status, "ok");
  assert.equal(brief.planner.ready, true);
  assert.equal(brief.planner.ageMs, 15000);
  assert.equal(brief.alerts.configured, true);
  assert.equal(brief.regie.ok, true);
  assert.equal(brief.backup.ok, true);
  assert.ok(JSON.stringify(brief).length < 700);
  const bad = watchdogBrief({ ...state, cadence: { lastAt: NOW - 20 * 60000 }, regieBackground: { ok: false, pending: 2, failed: 1 } }, NOW);
  assert.equal(bad.status, "alert");
  assert.ok(bad.alertChecks.includes("planner"));
  assert.equal(bad.regie.ok, false);
});

test("one prefetched source request feeds the order journal, REGIE and background without extra reads", async () => {
  const original = { fetch: globalThis.fetch, url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN };
  process.env.UPSTASH_REDIS_REST_URL = "https://redis.test";
  process.env.UPSTASH_REDIS_REST_TOKEN = "test";
  globalThis.fetch = async () => { throw Error("unexpected extra source request"); };
  try {
    const audit = await auditOrderJournal({ state: { tradingMode: "live" }, prefetched: null });
    assert.equal(audit.blocked, false);
    assert.equal(audit.checked, 0);
    const denied = await auditOrderJournal({ state: { tradingMode: "live" },
      prefetched: undefined, prefetchError: "persistent_store_daily_budget_exhausted" });
    assert.equal(denied.blocked, true, "a failed prefetch still blocks live orders");
    const regie = await updateBackgroundRegie({ market: { quotes: new Map() }, now: NOW, env: {},
      preloaded: { "regie-portfolio": null, "agent-advice": null, "signals-inbox": null, "agent-notifications": null },
      write: async () => { throw Error("unexpected source write"); },
      deliver: async () => ({ sent: [], failed: [] }) });
    assert.equal(regie.persisted, false);
    assert.equal(regie.portfolio.cash, 50);
  } finally {
    globalThis.fetch = original.fetch;
    for (const [name, value] of [["UPSTASH_REDIS_REST_URL", original.url], ["UPSTASH_REDIS_REST_TOKEN", original.token]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("the Worker sends a weekly all-healthy push through ntfy and can run from the weekly cron", async () => {
  let sent = null;
  const healthyResult = { ok: true, executionOk: true, cronStatus: "healthy", stopOk: true,
    cadence: { lastAt: NOW - 15000, ready: true }, budget: { percent: 42, level: "ok" } };
  const result = await sendHealthy({ NTFY_TOPIC: "week-topic" }, healthyResult, { now: NOW,
    fetcher: async (url, init) => { sent = { url, init }; return { ok: true, status: 200 }; } });
  assert.equal(result.sent, true);
  assert.deepEqual(result.channels, ["ntfy"]);
  assert.match(sent.url, /\/week-topic$/);
  assert.match(String(sent.init.body), /alles gezond/i);
  assert.equal(sent.init.headers.Priority, "default");
  assert.equal((await sendHealthy({}, healthyResult, { now: NOW })).reason, "alert_channel_not_configured");

  const original = globalThis.fetch;
  let posted = null;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://crypto.example/api/cron")) {
      return { ok: true, status: 200, json: async () => ({ trusted: true, cadence: { lastAt: Date.now(), ready: true },
        executionOk: true, status: "healthy", stopOk: true, budget: { percent: 10, level: "ok" } }) };
    }
    if (String(url).includes("ntfy.sh")) { posted = { url, init }; return { ok: true, status: 200 }; }
    throw Error(`unexpected fetch ${url}`);
  };
  try {
    let pending;
    await worker.scheduled({ cron: WEEKLY_HEALTH_CRON }, { APP_URL: "https://crypto.example", CRON_SECRET: "secret",
      NTFY_TOPIC: "weekly-topic" }, { waitUntil: (promise) => { pending = promise; } });
    await pending;
    assert.ok(posted, "the weekly cron sends the healthy push");
    assert.match(String(posted.init.body), /alles gezond/i);
  } finally {
    globalThis.fetch = original;
  }
});
