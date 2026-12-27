import test from "node:test";
import assert from "node:assert/strict";
import { buildRegieBackgroundAdvice, updateBackgroundRegie } from "../lib/regie-background.js";
import { updateNotifications } from "../lib/notifications.js";
import { normalizeRegiePortfolio } from "../lib/regie-portfolio.js";
import { initialLedger } from "../lib/paper.js";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const MIN = 60000;

function memoryStore(seed = {}) {
  const db = new Map(Object.entries(seed));
  const writes = [];
  return {
    db, writes,
    read: async (key) => (db.has(key) ? db.get(key) : null),
    readMany: async (keys) => Object.fromEntries(keys.map((key) => [key, db.has(key) ? db.get(key) : null])),
    write: async (key, value) => { writes.push(key); db.set(key, value); }
  };
}

function deskAdviceLog(latestAdvice, now = NOW) {
  return { version: 1, updatedAt: now, points: [], last: null, latestAdvice };
}

function readyLedger() {
  return { ...initialLedger(), startedAt: NOW - 3600000, endsAt: null, cash: 50,
    cadence: { ready: true, streak: 12, lastAt: NOW - 30000, checks: 12, delayed: 0, maxGapMs: 60000 },
    events: [] };
}

function deskMarket() {
  const rows = [
    { symbol: "BTC", market: "BTC-EUR", price: 42000, bid: 41999, ask: 42001, mid: 42000,
      change24h: 3, spreadPct: 0.01, volumeQuote: 50000000, rangePct: 3, stale: false },
    { symbol: "SOL", market: "SOL-EUR", price: 100, bid: 99.8, ask: 99.9, mid: 99.85,
      change24h: 3.5, spreadPct: 0.05, volumeQuote: 8000000, rangePct: 5, stale: false },
    { symbol: "ETH", market: "ETH-EUR", price: 1380, bid: 1379, ask: 1381, mid: 1380,
      change24h: 2.2, spreadPct: 0.07, volumeQuote: 20000000, rangePct: 4, stale: false }
  ];
  return {
    regime: "risk-on",
    universeMarkets: rows,
    quotes: { BTC: rows[0], SOL: rows[1], ETH: rows[2] },
    candidates: [
      { symbol: "ADA", confirmed: true, score: 90, plan: { stopPrice: 0.45, targetPrice: 0.55 },
        quote: { bid: 0.49, ask: 0.50, volumeQuote: 1000000 } }
    ],
    tracked: {
      SOL: { technical: { available: true, aligned: true, structure: true, volumeConfirmed: true,
        fiveMinute: { available: true, bullish: true, rsi: 55, volumeRatio: 2 },
        fifteenMinute: { available: true, volumeRatio: 2 },
        oneHour: { available: true, bullish: true, trend: true, aboveEma20: true, close: 101, ema20: 99 },
        fourHour: { available: true, bullish: true }, oneDay: { available: true, bullish: true } } }
    }
  };
}

test("background REGIE buys and sells with the exact desk advice and pushes both trades", async () => {
  const seeded = updateNotifications(null, { ledger: { events: [] }, now: NOW - 60000 }).notifications;
  const store = memoryStore({
    "agent-notifications": seeded,
    "agent-advice": deskAdviceLog({ at: NOW - 60000, selected: "SOL", verdict: "KOOP", symbol: "SOL",
      buyAdvices: [{ symbol: "SOL", advice: "KOOP", score: 72, levels: { stop: 99.1, target: 105 } }], sellAdvices: [] })
  });
  const pushes = [];
  const fetcher = async (url, init) => { pushes.push({ url, init }); return { ok: true, status: 200 }; };
  const market = {
    candidates: [{ symbol: "ADA", confirmed: true, score: 90, plan: { stopPrice: 0.45, targetPrice: 0.55 } }],
    quotes: { SOL: { bid: 99.8, ask: 99.9 }, ADA: { bid: 0.49, ask: 0.50 } }
  };
  const run = (now, quotes = market.quotes) => updateBackgroundRegie({
    market: { ...market, quotes }, ledger: readyLedger(), now, entryAllowed: true,
    env: { NTFY_TOPIC: "regie-test-topic" }, fetcher,
    readMany: store.readMany, write: store.write, retryDelaysMs: [0]
  });

  const opened = await run(NOW);
  assert.equal(opened.adviceSource, "desk");
  assert.equal(opened.opened, true);
  assert.equal(opened.events, 1);
  assert.equal(opened.added, 1);
  assert.equal(opened.delivery.sent[0].channel, "ntfy");
  assert.equal(opened.portfolio.positions.length, 1);
  assert.equal(opened.portfolio.positions[0].symbol, "SOL", "the desk advice is used, not the confirmed ADA candidate");
  assert.deepEqual(store.writes, ["regie-portfolio", "agent-notifications", "regie-portfolio"]);
  assert.equal(opened.pending, 0, "a delivered alert leaves no pending queue");
  assert.equal(pushes.length, 1);
  assert.match(pushes[0].url, /\/regie-test-topic$/);
  assert.match(String(pushes[0].init.body), /REGIE kocht fictief SOL\/EUR/);
  assert.match(String(pushes[0].init.body), /papieren order/);
  assert.equal(pushes[0].init.headers.Priority, "high");

  const beforeHold = store.writes.length;
  const held = await run(NOW + 30000);
  assert.equal(held.changed, false);
  assert.equal(held.events, 0);
  assert.equal(held.added, 0);
  assert.equal(store.writes.length, beforeHold, "holding does not rewrite storage");
  assert.equal(pushes.length, 1, "holding sends no push");

  store.db.set("agent-advice", deskAdviceLog({ at: NOW + MIN, selected: "SOL", verdict: "VERKOOP", symbol: "SOL",
    buyAdvices: [], sellAdvices: [{ symbol: "SOL", advice: "VERKOOP", score: 95 }] }, NOW + MIN));
  const sold = await run(NOW + MIN, { SOL: { bid: 100.2, ask: 100.3 } });
  assert.equal(sold.adviceSource, "desk");
  assert.equal(sold.closed, true);
  assert.equal(sold.added, 1);
  assert.equal(sold.portfolio.positions.length, 0);
  assert.equal(sold.portfolio.trades[0].reason, "advies");
  assert.equal(pushes.length, 2);
  assert.match(String(pushes[1].init.body), /REGIE verkocht fictief SOL\/EUR/);
  assert.match(String(pushes[1].init.body), /verkoopadvies/);
});

test("without a desk snapshot background REGIE uses the same bots and advice builder as the desk", async () => {
  const seeded = updateNotifications(null, { ledger: { events: [] }, now: NOW - 60000 }).notifications;
  const store = memoryStore({ "agent-notifications": seeded });
  const pushes = [];
  const fetcher = async (url, init) => { pushes.push({ url, init }); return { ok: true, status: 200 }; };
  const result = await updateBackgroundRegie({
    market: deskMarket(), ledger: readyLedger(), now: NOW, entryAllowed: true,
    env: { NTFY_TOPIC: "regie-test-topic" }, fetcher,
    readMany: store.readMany, write: store.write, retryDelaysMs: [0]
  });
  assert.equal(result.adviceSource, "berekend");
  assert.equal(result.adviceVerdict, "KOOP");
  assert.equal(result.opened, true);
  assert.equal(result.portfolio.positions[0].symbol, "SOL");
  assert.ok(result.portfolio.positions[0].adviceScore >= 65);
  assert.equal(pushes.length, 1);
  assert.match(String(pushes[0].init.body), /REGIE kocht fictief SOL\/EUR/);
  assert.equal(store.writes.includes("agent-advice"), false);
});

test("without a desk snapshot a real sell advice from the shared builder closes the REGIE position", async () => {
  const seeded = updateNotifications(null, { ledger: { events: [] }, now: NOW - 60000 }).notifications;
  const opened = updateBackgroundRegie({
    market: deskMarket(), ledger: readyLedger(), now: NOW, entryAllowed: true,
    env: {}, fetcher: async () => ({ ok: true, status: 200 }),
    readMany: async (keys) => Object.fromEntries(keys.map((key) => [key, key === "agent-notifications" ? seeded : null])),
    write: async () => {}, retryDelaysMs: [0]
  });
  const first = await opened;
  assert.equal(first.portfolio.positions.length, 1);
  const ledger = readyLedger();
  ledger.position = { symbol: "SOL", entry: 100, stop: 99.1, target: 105, units: 0.5, allocation: 50, openedAt: NOW - MIN };
  const store = memoryStore({
    "regie-portfolio": first.portfolio,
    "agent-notifications": seeded
  });
  const market = deskMarket();
  market.quotes.SOL = { ...market.quotes.SOL, bid: 99, ask: 99.1, price: 99.05, mid: 99.05 };
  market.universeMarkets = market.universeMarkets.map((row) => row.symbol === "SOL" ? market.quotes.SOL : row);
  const result = await updateBackgroundRegie({
    market, ledger, now: NOW + MIN, entryAllowed: true, env: {}, fetcher: async () => ({ ok: true, status: 200 }),
    readMany: store.readMany, write: store.write, retryDelaysMs: [0]
  });
  assert.equal(result.adviceSource, "berekend");
  assert.equal(result.closed, true);
  assert.equal(result.portfolio.trades[0].reason, "advies");
});

test("confirmed candidates alone do not create a buy advice and entryAllowed gates buys", () => {
  const market = { candidates: [{ symbol: "SOL", confirmed: true, score: 80,
    plan: { stopPrice: 99, targetPrice: 105 } }], quotes: { SOL: { bid: 99.8, ask: 100 } } };
  const waiting = buildRegieBackgroundAdvice({ market, ledger: readyLedger(), now: NOW, entryAllowed: true });
  assert.equal(waiting.source, "berekend");
  assert.notEqual(waiting.advice.verdict, "KOOP");
  assert.equal(waiting.advice.buyAdvices.filter((row) => row.advice === "KOOP").length, 0);
  const blocked = buildRegieBackgroundAdvice({ market: deskMarket(), ledger: readyLedger(), now: NOW, entryAllowed: false });
  assert.equal(blocked.advice.buyAdvices.filter((row) => row.advice === "KOOP").length, 0);
  assert.equal(blocked.advice.verdict, "WACHT");
});

test("background REGIE keeps the paperbot state and advance when a source read fails", async () => {
  await assert.rejects(updateBackgroundRegie({
    market: { candidates: [], quotes: {} }, now: NOW, entryAllowed: true,
    read: async () => { throw Error("persistent_store_daily_budget_exhausted"); },
    write: async () => {}, deliver: async () => ({ sent: [], failed: [], channels: {} })
  }), /persistent_store_daily_budget_exhausted/);
});

test("a failed REGIE push stays in the durable queue and retries without duplicating the archive", async () => {
  const seeded = updateNotifications(null, { ledger: { events: [] }, now: NOW - 60000 }).notifications;
  const store = memoryStore({
    "agent-notifications": seeded,
    "agent-advice": deskAdviceLog({ at: NOW - 60000, selected: "SOL", verdict: "KOOP", symbol: "SOL",
      buyAdvices: [{ symbol: "SOL", advice: "KOOP", score: 72, levels: { stop: 99.1, target: 105 } }], sellAdvices: [] })
  });
  let calls = 0;
  const fetcher = async () => { calls += 1; return { ok: calls > 1, status: calls > 1 ? 200 : 503 }; };
  const market = { candidates: [], quotes: { SOL: { bid: 99.8, ask: 99.9 } } };
  const run = (now) => updateBackgroundRegie({
    market, ledger: readyLedger(), now, entryAllowed: true,
    env: { NTFY_TOPIC: "regie-test-topic" }, fetcher,
    readMany: store.readMany, write: store.write, retryDelaysMs: [0]
  });
  const failed = await run(NOW);
  assert.equal(failed.added, 1);
  assert.equal(failed.pending, 1);
  assert.equal(failed.delivery.failed.length, 1);
  assert.equal(failed.portfolio.pendingAlerts.length, 1);
  assert.equal(store.db.get("agent-notifications").items.filter((item) => item.kind === "regie_buy").length, 1);

  const retried = await run(NOW + 30000);
  assert.equal(retried.changed, false, "the retry does not create a new trade");
  assert.equal(retried.added, 0, "the archive already contains the alert");
  assert.equal(retried.delivered, 1);
  assert.equal(retried.delivery.sent[0].channel, "ntfy");
  assert.equal(retried.pending, 0);
  assert.equal(retried.portfolio.pendingAlerts.length, 0);
  assert.equal(calls, 2, "the failed push is sent again on the next background run");
  assert.equal(store.db.get("agent-notifications").items.filter((item) => item.kind === "regie_buy").length, 1);
});

test("background REGIE respects the data gate and keeps trading while the paperbot holds its one position", async () => {
  const seeded = updateNotifications(null, { ledger: { events: [] }, now: NOW - 60000 }).notifications;
  const staleStore = memoryStore({
    "agent-notifications": seeded,
    "agent-advice": deskAdviceLog({ at: NOW - 60000, selected: "SOL", verdict: "KOOP", symbol: "SOL",
      buyAdvices: [{ symbol: "SOL", advice: "KOOP", score: 72, levels: { stop: 99.1, target: 105 } }], sellAdvices: [] })
  });
  const staleMarket = { candidates: [], quotes: { SOL: { bid: 99.8, ask: 99.9, at: NOW - 10 * MIN } } };
  const stale = await updateBackgroundRegie({ market: staleMarket, ledger: readyLedger(), now: NOW, entryAllowed: true,
    env: {}, fetcher: async () => ({ ok: true, status: 200 }),
    readMany: staleStore.readMany, write: staleStore.write, retryDelaysMs: [0] });
  assert.equal(stale.adviceVerdict, "GEBLOKKEERD");
  assert.equal(stale.opened, false);
  assert.equal(stale.portfolio.positions.length, 0);
  assert.equal(staleStore.writes.includes("regie-portfolio"), false, "a data-gate block changes no position");

  const ledger = readyLedger();
  ledger.position = { symbol: "BTC", entry: 42000, stop: 41580, target: 44100, units: 0.001, allocation: 42, openedAt: NOW - MIN };
  const advice = buildRegieBackgroundAdvice({ market: deskMarket(), ledger, now: NOW, entryAllowed: true, regiePositions: 0 });
  assert.equal(advice.source, "berekend");
  assert.equal(advice.advice.verdict, "KOOP", "the paperbot max-position veto does not stop the REGIE practice");
  assert.equal(advice.advice.regieRisk.paperbotPositionOnlyVeto, true);
});

test("regieOnly notifications leave other desk signatures and baselines untouched", () => {
  const base = updateNotifications(null, { ledger: { events: [] }, now: NOW }).notifications;
  const before = { last: base.last, seenOpenedAt: base.seenOpenedAt, seenClosedAt: base.seenClosedAt, lastDigestDay: base.lastDigestDay };
  const result = updateNotifications(base, { ledger: { events: [] }, now: NOW + MIN, regieOnly: true,
    regieEvents: [{ type: "opened", symbol: "ADA", at: NOW + MIN, entry: 0.5, stop: 0.45, target: 0.55, allocation: 9.5 }] });
  assert.equal(result.added.length, 1);
  assert.equal(result.added[0].kind, "regie_buy");
  assert.deepEqual(result.notifications.last, before.last);
  assert.equal(result.notifications.seenOpenedAt, before.seenOpenedAt);
  assert.equal(result.notifications.seenClosedAt, before.seenClosedAt);
  assert.equal(result.notifications.lastDigestDay, before.lastDigestDay);
  assert.equal(normalizeRegiePortfolio(null).positions.length, 0);
});
