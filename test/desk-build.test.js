import test from "node:test";
import assert from "node:assert/strict";
import { buildDesk, clearDeskCache } from "../lib/desk.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const ticker = (base, { bid, last, open, volumeQuote = "50000000" }) => ({
  market: `${base}-EUR`, base, bid: String(bid), ask: String(bid + 1), last: String(last), open: String(open),
  high: String(last * 1.02), low: String(last * 0.98), volumeQuote, timestamp: String(NOW - 1000)
});
const response = (body) => ({ ok: true, status: 200, json: async () => body });

function fakeBitvavo(url) {
  if (url.endsWith("/ticker/24h")) return response([
    ticker("BTC", { bid: 42000, last: 42005, open: 41000 }), ticker("ETH", { bid: 1380, last: 1385, open: 1350 }),
    ticker("SOL", { bid: 54, last: 54.2, open: 52 })
  ]);
  if (url.endsWith("/markets")) return response([
    { market: "BTC-EUR", status: "trading" }, { market: "ETH-EUR", status: "trading" }, { market: "SOL-EUR", status: "trading" }
  ]);
  if (url.includes("/candles?")) return response([]);
  if (url.includes("/book?")) return response({ bids: [], asks: [] });
  if (url.includes("/trades?")) return response([]);
  throw Error(`unexpected_url:${url}`);
}

test("buildDesk combines consensus, track record, health and warnings without Redis", async () => {
  const oldUrl = process.env.UPSTASH_REDIS_REST_URL, oldToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  clearDeskCache();
  try {
    const desk = await buildDesk({ symbol: "BTC", now: NOW, fetcher: async (url) => fakeBitvavo(url) });
    assert.equal(desk.readOnly, true);
    assert.equal(desk.selected, "BTC");
    assert.equal(desk.agents.length, 10);
    assert.equal(desk.agents.some((agent) => "action" in agent), false);
    assert.deepEqual(desk.warnings, ["persistent_store_missing"]);
    assert.equal(desk.warning, "persistent_store_missing");
    assert.equal(desk.consensus.verdict, "BLOCKED");
    assert.match(desk.consensus.nextStep, /Upstash Redis/);
    assert.ok(desk.consensus.sides.some((side) => side.agentId === "risk" && side.stance === "block"));
    assert.equal(desk.trackRecord.bots.length, 5);
    assert.equal(desk.trackRecord.pending, 0, "no pending calls are shown when storage cannot save them");
    assert.ok(Array.isArray(desk.trackRecord.horizons));
    assert.equal(desk.health.trackRecord.writeOk, false);
    assert.equal(desk.health.trackRecord.changedCount, 0);
    assert.equal(desk.health.storage.configured, false);
    assert.equal(desk.health.storage.readOk, false);
    assert.equal(desk.health.market.tickersOk, true);
    assert.equal(desk.health.market.failedCandles, 0);
    assert.equal(desk.health.market.orderBookOk, false);
    assert.equal(desk.health.journal.savedAt, null);
    assert.equal(desk.health.journal.writeOk, false);
    assert.equal(desk.selfcheck, undefined);
    const risk = desk.agents.find((agent) => agent.id === "risk");
    assert.match(risk.nextSteps[0], /Upstash Redis/);
    assert.equal(desk.log.length, 10);
    assert.ok(desk.log.every((entry) => typeof entry.evidence === "string" && entry.reason));
  } finally {
    if (oldUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = oldUrl;
    if (oldToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = oldToken;
    clearDeskCache();
  }
});

test("a self-check reports missing storage instead of pretending it passed", async () => {
  const oldUrl = process.env.UPSTASH_REDIS_REST_URL, oldToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  clearDeskCache();
  try {
    const desk = await buildDesk({ symbol: "BTC", now: NOW, selfcheck: true, fetcher: async (url) => fakeBitvavo(url) });
    assert.ok(desk.selfcheck);
    assert.equal(desk.selfcheck.ok, false);
    assert.ok(Number.isFinite(desk.selfcheck.checkedAt));
    const check = Object.fromEntries(desk.selfcheck.checks.map((item) => [item.id, item]));
    assert.equal(check.opslag.ok, false);
    assert.equal(check.journaal.ok, false);
    assert.match(check.journaal.detail, /Geen blijvende opslag gekoppeld/);
    assert.equal(check.markt.ok, false, "no candles means the market check cannot pass");
    assert.equal(check.budget.optional, true);
    assert.equal(check.strategie.optional, true);
  } finally {
    if (oldUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = oldUrl;
    if (oldToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = oldToken;
    clearDeskCache();
  }
});
