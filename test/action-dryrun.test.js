import test from "node:test";
import assert from "node:assert/strict";
import { buildActionCenter } from "../lib/action-center.js";
import { runLiveDryRun, updateLiveDryRun } from "../lib/live-dry-run.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const json = (body) => ({ ok: true, status: 200, json: async () => body });

test("action center is quiet on a healthy desk and orders critical items first", () => {
  const quiet = buildActionCenter({ portfolio: { position: null, pending: null }, trading: { mode: "paper" },
    ledger: { cadence: { ready: true }, live: {} }, dataTrust: { status: "ok" }, priceTriggers: { items: [] }, now: NOW });
  assert.equal(quiet.items.length, 0);
  assert.equal(quiet.summary, "Geen acties nodig; de desk is rustig.");
  assert.equal(quiet.readOnly, true);

  const busy = buildActionCenter({
    portfolio: { position: { symbol: "BTC", entry: 100, stop: 101, openedAt: NOW - 60000 }, pending: null },
    trading: { mode: "live", blocked: { reason: "protective_stop_missing", at: NOW - 5000 },
      position: { symbol: "ETH", openedAt: NOW - 120000 }, budget: { day: { limitEur: 5, remainingEur: 0.5, hit: false } } },
    ledger: { live: { pendingOrder: { side: "buy", symbol: "ETH", uncertain: true, orderId: null, at: NOW - 30000 } },
      cadence: { ready: false } },
    orderJournal: { blocked: true, counts: { quarantined: 1 }, blockingReasons: ["Onzekere order blokkeert nieuwe orders."],
      quarantined: [{ symbol: "SOL", quarantinedAt: NOW - 90000 }] },
    dataTrust: { status: "block", summary: "Kraken wijkt af.", checkedAt: NOW - 4000 },
    priceTriggers: { items: [{ symbol: "BTC", near: true, status: "in-zone" }] },
    planner: { verdict: "late", lastAt: NOW - 4 * 60000 },
    liveDryRun: { last: { status: "blocked", symbol: "BTC", at: NOW - 2000, blockers: [{ code: "protective_stop_missing", message: "Stop ontbreekt." }] } },
    now: NOW
  });
  assert.equal(busy.items[0].severity, "critical");
  assert.equal(busy.items[0].priority, 1);
  assert.equal(busy.items.filter((item) => item.id === "live-blocked").length, 1);
  assert.ok(busy.items.some((item) => item.id === "live-stop-missing"));
  assert.ok(busy.items.some((item) => item.id === "live-order-uncertain"));
  assert.ok(busy.items.some((item) => item.id === "order-journal-quarantine"));
  assert.ok(busy.items.some((item) => item.id === "paper-stop-invalid"));
  assert.ok(busy.items.some((item) => item.id === "budget-low-day"));
  assert.ok(busy.items.some((item) => item.id === "dryrun-blocked"));
  assert.ok(busy.items.some((item) => item.id === "triggers-near"));
  assert.ok(busy.items.findIndex((item) => item.severity === "critical") <= busy.items.findIndex((item) => item.severity === "warning"));
  assert.ok(busy.counts.critical > 0 && busy.counts.warning > 0);
});

test("action center flags quarantine, expired pending zone and low remaining loss room", () => {
  const result = buildActionCenter({
    portfolio: { position: null, pending: { symbol: "SOL", entry: 10, stop: 9, expiresAt: NOW - 1000, publishedAt: NOW - 1800000 } },
    trading: { mode: "paper", budget: { week: { limitEur: 10, remainingEur: 1.5, hit: false }, total: { limitEur: 20, remainingEur: 20, hit: true } } },
    ledger: { cadence: { ready: true }, live: {} }, dataTrust: { status: "warn", summary: "Spread wijd." },
    priceTriggers: { items: [], nearCount: 2 },
    orderJournal: { blocked: false, counts: { quarantined: 0 } }, now: NOW
  });
  assert.ok(result.items.some((item) => item.id === "pending-expired"));
  assert.ok(result.items.some((item) => item.id === "budget-hit-total"));
  assert.ok(result.items.some((item) => item.id === "budget-low-week"));
  assert.ok(result.items.some((item) => item.id === "datatrust-warn"));
  assert.ok(result.items.some((item) => item.id === "triggers-near-count"));
});

const paperPositionState = () => ({
  mode: "paper", tradingMode: "paper", startedAt: NOW - 8 * 86400000, cadence: { ready: true }, lastCheck: { entryReady: true }, cash: 0,
  events: Array.from({ length: 30 }, (_, i) => ({ type: "closed", at: NOW - 8 * 86400000 + i * 6 * 3600000, net: 0.4 })),
  position: { symbol: "BTC", entry: 100, stop: 99, target: 105, allocation: 50, units: 0.49, publishedAt: NOW - 600000, openedAt: NOW - 300000 },
  pending: null, live: { audit: [], trades: [], blocked: null }
});

const liveEnv = () => ({ LIVE_TRADING_ENABLED: "1", BITVAVO_API_KEY: "key", BITVAVO_API_SECRET: "secret" });

test("dry-run is idle in paper mode without credentials and makes no request", async () => {
  let calls = 0;
  const result = await runLiveDryRun({ state: { mode: "paper", tradingMode: "paper", live: {} },
    env: {}, fetcher: async () => { calls += 1; throw Error("no network expected"); }, now: NOW });
  assert.equal(result.action, "no_action");
  assert.equal(result.status, "idle");
  assert.equal(result.readOnly, true);
  assert.equal(result.orderPlaced, false);
  assert.equal(calls, 0);
});

test("dry-run builds a complete buy and stop preview using read-only preflight", async () => {
  const methods = [];
  const fetcher = async (url, init = {}) => {
    const method = init.method || "GET";
    methods.push({ method, url });
    if (method !== "GET") throw Error("write endpoint must never be called");
    if (url === "https://api.bitvavo.com/v2/balance") return json([{ symbol: "EUR", available: "55", inOrder: "0" }]);
    if (url === "https://api.bitvavo.com/v2/ordersOpen") return json([]);
    throw Error("unexpected " + url);
  };
  const result = await runLiveDryRun({ state: paperPositionState(), env: liveEnv(), fetcher, now: NOW,
    market: { quotes: { BTC: { bid: 99.9, ask: 100, at: NOW } } },
    orderBook: { bids: [[99.9, 2]], asks: [[100, 2]] } });
  assert.equal(result.action, "would_buy");
  assert.equal(result.status, "ready");
  assert.equal(result.orderPreview.market, "BTC-EUR");
  assert.ok(Number(result.orderPreview.amountQuote) > 1);
  assert.ok(result.orderPreview.amountText);
  assert.ok(result.orderPreview.stopBodyText);
  assert.equal(result.account.checked, true);
  assert.equal(result.account.eurAvailable, 55);
  assert.ok(result.checks.some((check) => check.key === "buy_precision" && check.status === "ok"));
  assert.ok(result.checks.some((check) => check.key === "stop_precision" && check.status === "ok"));
  assert.equal(methods.every((call) => call.method === "GET"), true);
  assert.ok(methods.some((call) => call.url.endsWith("/balance")));
});

test("dry-run blocks a buy with missing stop and a sell never depends on readiness", async () => {
  const broken = paperPositionState();
  broken.position.stop = 0;
  const blocked = await runLiveDryRun({ state: broken, env: {}, now: NOW,
    market: { quotes: { BTC: { bid: 99.9, ask: 100 } } } });
  assert.equal(blocked.action, "would_buy");
  assert.equal(blocked.status, "blocked");
  assert.ok(blocked.blockers.some((row) => row.code === "stop_missing"));

  const sellState = { mode: "paper", tradingMode: "paper", position: null, pending: null, cash: 50,
    live: { audit: [], trades: [], blocked: null, position: { symbol: "BTC", market: "BTC-EUR", units: 0.49, openedAt: NOW - 60000, entry: 100, stop: 99 } } };
  const methods = [];
  const fetcher = async (url, init = {}) => {
    const method = init.method || "GET";
    methods.push(method);
    if (method !== "GET") throw Error("write endpoint called");
    if (url.endsWith("/balance")) return json([{ symbol: "EUR", available: "50", inOrder: "0" }]);
    if (url.endsWith("/ordersOpen")) return json([]);
    throw Error("unexpected " + url);
  };
  const sold = await runLiveDryRun({ state: sellState, env: liveEnv(), fetcher, now: NOW });
  assert.equal(sold.action, "would_sell");
  assert.equal(sold.status, "ready");
  assert.ok(sold.orderPreview.amountText);
  assert.equal(methods.every((method) => method === "GET"), true);
});

test("dry-run waits on uncertain pending order, flags live position without stop and survives errors", async () => {
  const uncertainState = { mode: "paper", tradingMode: "paper", live: {
    pendingOrder: { side: "buy", symbol: "BTC", market: "BTC-EUR", uncertain: true, orderId: null, at: NOW - 1000 } } };
  const uncertain = await runLiveDryRun({ state: uncertainState, env: {}, now: NOW });
  assert.equal(uncertain.action, "would_recover");
  assert.equal(uncertain.status, "blocked");
  assert.ok(uncertain.blockers.some((row) => row.code === "order_outcome_uncertain"));

  const holdState = { mode: "paper", tradingMode: "paper", cash: 0,
    position: { symbol: "BTC", entry: 100, stop: 99, allocation: 50, units: 0.49 },
    live: { position: { symbol: "BTC", market: "BTC-EUR", units: 0.49, openedAt: NOW - 1000, entry: 100, stop: 99 }, audit: [], trades: [] } };
  const hold = await runLiveDryRun({ state: holdState, env: {}, now: NOW });
  assert.equal(hold.action, "would_hold");
  assert.equal(hold.status, "blocked");
  assert.ok(hold.blockers.some((row) => row.code === "protective_stop_missing"));

  const brokenState = {};
  Object.defineProperty(brokenState, "live", { get() { throw Error("state kapot"); } });
  const errored = await runLiveDryRun({ state: brokenState, env: {}, now: NOW });
  assert.equal(errored.status, "error");
  assert.equal(errored.action, "error");
});

test("updateLiveDryRun bounds history, counts runs and never throws", async () => {
  let dry = null;
  for (let i = 0; i < 25; i++) {
    const result = await updateLiveDryRun(dry, { state: { mode: "paper", tradingMode: "paper", live: {} }, env: {}, now: NOW + i * 1000 });
    dry = result.state;
  }
  assert.equal(dry.items.length, 20);
  assert.equal(dry.stats.runs, 25);
  assert.equal(dry.last.action, "no_action");

  const broken = await updateLiveDryRun(dry, { state: null, env: {}, now: NOW + 30000, fetcher: () => { throw Error("fetcher mag niet gebruikt worden"); } });
  assert.equal(broken.state.stats.runs, 26);
  assert.equal(broken.state.items.length, 20);
});
