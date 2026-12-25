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
    assert.ok(desk.actionCenter && Array.isArray(desk.actionCenter.items));
    assert.equal(desk.orderJournal.blocked, false);
    assert.equal(desk.executionPolicy.items.length, 0);
    assert.equal(desk.paperFillModel.orderPlaced, false);
    assert.ok(Array.isArray(desk.tradePlanner.items));
    assert.ok(desk.trialPromotion && Array.isArray(desk.trialPromotion.items));
    assert.equal(desk.portfolioRisk.readOnly, true);
    assert.equal(desk.liveDryRun.last, null);
    assert.ok(Array.isArray(desk.advicePassports.items));
    assert.equal(typeof desk.adviceRegime.summary, "string");
    for (const key of ["coinTime", "paperValidation", "candidateTimeline", "liveRehearsal", "recoveryWizard",
      "promotionPlan", "orderDrills", "botValue", "entryGuard", "adviceStability", "weeklyReview"]) {
      assert.ok(desk[key] && typeof desk[key] === "object", `${key} is part of the desk payload`);
    }
    assert.ok(desk.botValue.items.length === 10);
    assert.ok(desk.weeklyReview.choices.length <= 3);
    assert.equal(desk.orderDrills.ok, true);
    assert.equal(desk.entryGuard.readOnly, true);
    assert.equal(desk.selected, "BTC");
    assert.equal(desk.agents.length, 10);
    assert.ok(desk.coinDossiers && Array.isArray(desk.coinDossiers.items), "coin dossiers are part of the desk payload");
    assert.equal(desk.coinDossiers.items.length, 1);
    assert.equal(desk.coinDossiers.items[0].symbol, "BTC");
    assert.equal(desk.coinDossiers.items[0].verdict, "geen-data");
    assert.ok(desk.agents.every((agent) => agent.findings.some((finding) => finding.key === "muntdossier")));
    assert.equal(desk.agentFlow.length, 10);
    assert.ok(desk.agentFlow.find((bot) => bot.id === "signal").sources.includes("signalen"));
    assert.ok(desk.agentFlow.find((bot) => bot.id === "chief").sources.includes("kaarsen"));
    assert.equal(desk.agentSources.length, 6);
    assert.equal(desk.agents.some((agent) => "action" in agent), false);
    assert.equal(desk.collaboration.coordinator.name, "ORKEST");
    assert.equal(desk.collaboration.teams.length, 3);
    assert.equal(desk.collaboration.solo.length, 2);
    assert.equal(desk.collaboration.assignments.length, 10);
    assert.equal(desk.collaboration.charts.activity.length, 10);
    assert.equal(desk.collaboration.charts.matrix.cells.length, 45);
    assert.equal(desk.advice.advisor.name, "REGIE");
    assert.equal(desk.advice.orderPlaced, false);
    assert.equal(desk.advice.readOnly, true);
    assert.equal(desk.advice.inputs.length, 10);
    assert.ok(Array.isArray(desk.advice.buyAdvices) && Array.isArray(desk.advice.sellAdvices));
    assert.equal(desk.health.advice.writeOk, false);
    assert.equal(desk.scoreboard.horizons.length, 4);
    assert.deepEqual(desk.scoreboard.horizons.map((horizon) => horizon.key), ["15m", "1h", "4h", "24h"]);
    assert.equal(desk.scoreboard.advice.length, 7);
    assert.equal(desk.scoreboard.teams.length, 3);
    assert.equal(desk.scoreboard.pending, 0, "no pending scoreboard entries are shown when storage cannot save them");
    assert.deepEqual(desk.scoreboard.recent, []);
    assert.equal(desk.health.scoreboard.writeOk, false);
    assert.equal(desk.health.scoreboard.pending, 0);
    assert.equal(desk.botHealth.bots.length, 10);
    assert.equal(desk.agents.every((agent) => agent.health && typeof agent.health.status === "string"), true);
    assert.ok(Array.isArray(desk.priceTriggers.items));
    assert.equal(typeof desk.priceTriggers.nearCount, "number");
    assert.equal(desk.regiePortfolio.readOnly, true);
    assert.equal(desk.regiePortfolio.orderPlaced, false);
    assert.equal(desk.regiePortfolio.initialCash, 50);
    assert.equal(desk.regiePortfolio.persistent, false);
    assert.equal(desk.regiePortfolio.benchmark.paperbot.equity, 50);
    assert.equal(desk.health.regiePortfolio.writeOk, false);
    assert.equal(typeof desk.health.botHealth.ok, "boolean");
    assert.equal(typeof desk.health.botHealth.warningCount, "number");
    assert.equal(desk.health.deadMan.plannerStale, true, "the planner has no trusted call in the fixture");
    assert.equal(desk.live.mode, "paper");
    assert.equal(desk.live.deadMan.plannerStale, true);
    assert.equal(desk.live.caps.dailyLossPct, 0.1);
    assert.equal(desk.live.caps.weeklyLossPct, 0.2);
    assert.equal(desk.live.caps.totalLossPct, 0.3);
    assert.equal(desk.live.caps.maxOrderEur, 25);
    assert.equal(desk.live.budget.day.remainingEur, null);
    assert.equal(typeof desk.advice.blocker?.label, "string");
    assert.equal(typeof desk.advice.blocker?.fix, "string");
    assert.ok(desk.advice.buyAdvices.every((row) => row.paperbot && "differs" in row.paperbot));
    assert.deepEqual(desk.warnings, ["persistent_store_missing"]);
    assert.equal(desk.warning, "persistent_store_missing");
    assert.equal(desk.consensus.verdict, "BLOCKED");
    assert.match(desk.consensus.nextStep, /Upstash Redis/);
    assert.ok(desk.consensus.sides.some((side) => side.agentId === "risk" && side.stance === "block"));
    assert.equal(desk.trackRecord.bots.length, 6);
    assert.equal(desk.trackRecord.pending, 0, "no pending calls are shown when storage cannot save them");
    assert.deepEqual(desk.trackRecord.horizons.map((horizon) => horizon.key), ["15m", "1h", "4h", "24h", "7d"]);
    assert.equal(desk.scoutResearch.items.length, 2, "BTC and ETH pass the SCOUT window in the fixture");
    assert.deepEqual(desk.scoutResearch.items.map((item) => item.symbol), ["ETH", "BTC"]);
    assert.equal(desk.scoutResearch.health.candidates, 2);
    assert.equal(desk.scoutResearch.health.complete, 0);
    assert.equal(desk.scoutResearch.items[0].checks.orderboek, false);
    assert.equal(desk.health.research.failedFields, 14);
    assert.deepEqual(desk.notifications.items, []);
    assert.equal(desk.notifications.persistent, false);
    assert.equal(desk.health.notifications.writeOk, false);
    assert.equal(desk.health.market.cacheTtlMs, 10000);
    assert.equal(desk.health.market.cached, false);
    assert.ok(Array.isArray(desk.portfolio.tradeReviews));
    assert.equal(desk.portfolio.reviewOutcomes.bots.length, 6);
    assert.equal(desk.portfolio.reviewOutcomes.counts.closed, 0);
    assert.equal(desk.shadowPortfolios.items.length, 11);
    assert.deepEqual(desk.shadowPortfolios.items.map((item) => item.id), ["control", "early", "risk-on", "cautious", "half-size", "atr-stop", "trailing-stop", "trend-hold", "no-slow-trend", "no-hour-filter", "low-volume"]);
    assert.ok(desk.shadowPortfolios.items.every((item) => item.initialCash === 50 && item.tradesCount === 0 && item.evaluation.verdict === "onbeslist"));
    assert.equal(desk.shadowPortfolios.benchmark.id, "cash");
    assert.equal(desk.shadowPortfolios.benchmark.netPnl, 0);
    assert.match(desk.shadowPortfolios.evaluationRule, /95%-band/);
    assert.equal(desk.entryBlockers.scans, 0);
    assert.deepEqual(desk.entryBlockers.items, []);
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

test("the top SCOUT picks get complete order book, trades and multi-frame research", async () => {
  const oldUrl = process.env.UPSTASH_REDIS_REST_URL, oldToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  clearDeskCache();
  const now = NOW;
  const candles = (count, step, base) => Array.from({ length: count }, (_, index) => {
    const at = now - (count - index) * step;
    const close = base * (1 + index * 0.0004);
    return [at, close * 0.999, close * 1.001, close * 0.998, close, 100 + index];
  });
  const richFetcher = async (url) => {
    if (url.endsWith("/ticker/24h")) return response([
      ticker("BTC", { bid: 42000, last: 42005, open: 41000 }), ticker("ETH", { bid: 1380, last: 1385, open: 1350 }),
      ticker("SOL", { bid: 54, last: 54.2, open: 52 })
    ]);
    if (url.endsWith("/markets")) return response([{ market: "BTC-EUR", status: "trading" }, { market: "ETH-EUR", status: "trading" }, { market: "SOL-EUR", status: "trading" }]);
    if (url.includes("/candles?interval=5m")) return response(candles(80, 300000, 100));
    if (url.includes("/candles?interval=15m")) return response(candles(80, 900000, 100));
    if (url.includes("/candles?interval=1h")) return response(candles(80, 3600000, 95));
    if (url.includes("/candles?interval=4h")) return response(candles(80, 4 * 3600000, 90));
    if (url.includes("/candles?interval=1d")) return response(candles(80, 86400000, 80));
    if (url.includes("/book?")) return response({ bids: [["99", "10"], ["98", "20"]], asks: [["100", "12"], ["101", "15"]] });
    if (url.includes("/trades?")) return response([{ price: "99", amount: "3", side: "buy", timestamp: now - 2000 }, { price: "100", amount: "2", side: "sell", timestamp: now - 1000 }]);
    throw Error(`unexpected_url:${url}`);
  };
  try {
    const desk = await buildDesk({ symbol: "ETH", now, fetcher: richFetcher });
    assert.equal(desk.scoutResearch.items.length, 2);
    assert.ok(desk.scoutResearch.items.every((item) => item.complete), "all seven research checks pass with complete market data");
    assert.equal(desk.health.research.complete, 2);
    const eth = desk.scoutResearch.items.find((item) => item.symbol === "ETH");
    assert.equal(eth.rank, 1);
    assert.equal(eth.orderBook.available, true);
    assert.equal(eth.orderBook.levels, 4);
    assert.ok(eth.orderBook.depth2pct > 0);
    assert.equal(eth.flow.available, true);
    assert.equal(eth.flow.count, 2);
    assert.equal(eth.flow.netFlow, 97);
    assert.equal(eth.technical.available, true);
    assert.equal(eth.technical.hour.available, true);
    assert.equal(eth.technical.day.available, true);
    assert.ok(Number.isFinite(eth.technical.rsi5m));
    assert.ok(Number.isFinite(eth.technical.volumeRatio));
    assert.deepEqual(Object.keys(eth.checks).sort(), ["15m", "1d", "1u", "4u", "5m", "orderboek", "trades"].sort());
    const chief = desk.agents.find((agent) => agent.id === "chief");
    assert.ok(chief.findings.some((finding) => finding.label === "BTC 7 dagen"));
    assert.ok(chief.findings.some((finding) => finding.label === "Volatiliteit 7d"));
  } finally {
    if (oldUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = oldUrl;
    if (oldToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = oldToken;
    clearDeskCache();
  }
});

test("the short market cache reuses a recent Bitvavo snapshot and reports it", async () => {
  const oldUrl = process.env.UPSTASH_REDIS_REST_URL, oldToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  clearDeskCache();
  let tickerCalls = 0;
  const fetcher = async (url) => { if (url.endsWith("/ticker/24h")) tickerCalls += 1; return fakeBitvavo(url); };
  try {
    const first = await buildDesk({ symbol: "BTC", now: NOW, fetcher });
    const second = await buildDesk({ symbol: "BTC", now: NOW, fetcher });
    assert.equal(first.health.market.cached, false);
    assert.equal(second.health.market.cached, true);
    assert.equal(tickerCalls, 1, "the second call within ten seconds reuses the market snapshot");
    const other = await buildDesk({ symbol: "ETH", now: NOW, fetcher });
    assert.equal(other.selected, "ETH");
    assert.equal(other.health.market.cached, false);
    assert.equal(tickerCalls, 2);
    clearDeskCache();
    const auto = await buildDesk({ now: NOW, fetcher });
    const explicit = await buildDesk({ symbol: auto.selected, now: NOW, fetcher });
    assert.equal(auto.health.market.cached, false);
    assert.equal(explicit.health.market.cached, true, "the saved selection reuses the automatic snapshot");
    assert.equal(tickerCalls, 3);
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
    assert.equal(check.onderzoek.optional, true);
    assert.equal(check.onderzoek.ok, false);
  } finally {
    if (oldUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = oldUrl;
    if (oldToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = oldToken;
    clearDeskCache();
  }
});
