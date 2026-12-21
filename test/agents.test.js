import test from "node:test";
import assert from "node:assert/strict";
import { AGENTS, JOURNAL_MAX_ENTRIES, JOURNAL_REPEAT_COOLDOWN_MS, buildSpotlight, evaluateAgents, normalizeJournal, summarizeBtcWeek, updateJournal } from "../lib/agents.js";
import { buildPortfolio, emaSeries, normalizeMarketRows, summarizeOrderBook, summarizeTrades } from "../lib/desk.js";
import { plannerSummary } from "../lib/cadence.js";
import { ledgerGovernor } from "../lib/risk-rules.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const RULES = { maxDailyLoss: 0.02, maxTotalLoss: 0.07, maxPositions: 1 };

function makeMarket(symbol, { change24h = 2, volumeQuote = 2_000_000, bid = 100, spreadPct = 0.05, rangePct = 5, stale = false, ...extra } = {}) {
  const ask = bid * (1 + spreadPct / 100), mid = (bid + ask) / 2, price = mid, open = price / (1 + change24h / 100);
  return { symbol, market: `${symbol}-EUR`, bid, ask, mid, price, open, high: price * 1.02, low: price * 0.98,
    change24h, rangePct, spreadPct, volumeQuote, timestamp: NOW - 5000, stale, ...extra };
}

function baseMarkets() {
  return [
    makeMarket("BTC", { bid: 42000, change24h: 1.8, volumeQuote: 50_000_000, spreadPct: 0.01 }),
    makeMarket("ETH", { bid: 1380, change24h: 2.2, volumeQuote: 20_000_000, spreadPct: 0.02 }),
    makeMarket("SOL", { bid: 54, change24h: 3.5, volumeQuote: 8_000_000, spreadPct: 0.03 }),
    makeMarket("ADA", { bid: 0.12, change24h: 2.0, volumeQuote: 1_000_000, spreadPct: 0.08 })
  ];
}

const healthyTechnical = {
  available: true, aligned: true, structure: true, volumeConfirmed: true,
  fiveMinute: { available: true, bullish: true, rsi: 58, volumeRatio: 1.8, close: 54, ema20: 53, ema50: 52 },
  fifteenMinute: { available: true, volumeRatio: 1.2 },
  oneHour: { available: true, close: 54, ema20: 53 },
  fourHour: { available: true }, oneDay: { available: true }
};

const healthyBook = {
  available: true, depth2pct: 500000, bidValue: 600000, askValue: 400000, imbalancePct: 20,
  largestBid: { price: 53.7, size: 9000, value: 483300 }, largestAsk: { price: 53.95, size: 2000, value: 107900 }
};

const healthyFlow = { available: true, count: 30, netFlow: 1000, buyValue: 5000, sellValue: 4000 };

function healthyLedger(overrides = {}) {
  return {
    mode: "paper", initialCash: 5, cash: 5, realized: 0, wins: 0, losses: 0, paused: false,
    position: null, pending: null, events: [], startedAt: NOW - 86400000, endsAt: NOW + 6 * 86400000,
    cadence: { streak: 12, lastAt: NOW - 30000, ready: true, checks: 12, daily: {} }, ...overrides
  };
}

function makeContext(overrides = {}) {
  const markets = overrides.markets || baseMarkets();
  const ledger = overrides.ledger || healthyLedger();
  const selected = overrides.selected || "SOL";
  const quotes = new Map(markets.map((row) => [row.symbol, row]));
  const portfolio = buildPortfolio(ledger, quotes, NOW);
  return {
    now: NOW, selected, selectedMarket: markets.find((row) => row.symbol === selected) || markets[0], markets,
    technical: healthyTechnical, orderBook: healthyBook, flow: healthyFlow, portfolio,
    governor: ledgerGovernor(ledger, RULES, NOW), planner: plannerSummary(ledger.cadence, NOW),
    ledgerReadOk: true, ledger: { paused: Boolean(ledger.paused) }, mode: "paper",
    signals: { configured: false, inbox: { signals: [], seen: [] }, audit: { ok: true, entries: 0, brokenAt: null } },
    strategyReport: null, journal: normalizeJournal(null), ...overrides
  };
}
const byId = (agents) => Object.fromEntries(agents.map((agent) => [agent.id, agent]));

test("the desk has ten named bots, each with an own role, colour and character", () => {
  assert.deepEqual(AGENTS.map((agent) => agent.name), ["CHIEF", "SCOUT", "RUG", "WHALE", "SNIPER", "RISK", "EXIT", "SHILL", "SIGNAL", "JOURNAL"]);
  assert.equal(new Set(AGENTS.map((agent) => agent.id)).size, 10);
  assert.equal(new Set(AGENTS.map((agent) => agent.color)).size, 10);
  assert.equal(new Set(AGENTS.map((agent) => agent.character)).size, 10);
  for (const agent of AGENTS) {
    assert.ok(agent.role.length > 3);
    assert.match(agent.color, /^#[0-9a-f]{6}$/);
  }
});

test("a healthy live snapshot gives every bot its own evidence and verdict", () => {
  const agents = evaluateAgents(makeContext());
  assert.equal(agents.length, 10);
  for (const agent of agents) {
    assert.ok(agent.headline.length > 8, `${agent.name} needs a headline`);
    assert.ok(agent.summary.length > 12, `${agent.name} needs a summary`);
    assert.ok(agent.status.length > 1);
    assert.ok(agent.findings.length >= 3, `${agent.name} needs at least three findings`);
    for (const finding of agent.findings) {
      assert.equal(typeof finding.label, "string");
      assert.equal(typeof finding.value, "string");
    }
    assert.equal("action" in agent, false, "bots never carry an order action");
  }
  const bots = byId(agents);
  assert.equal(bots.chief.verdict, "RISK_ON");
  assert.match(bots.chief.headline, /Risk-on/);
  assert.equal(bots.scout.verdict, "KANS");
  assert.equal(bots.scout.symbol, "SOL", "SOL has the strongest healthy momentum/volume score");
  assert.equal(bots.rug.verdict, "SCHOON");
  assert.equal(bots.whale.verdict, "BID_HEAVY");
  assert.equal(bots.sniper.verdict, "SETUP_KLAAR");
  assert.equal(bots.risk.verdict, "BINNEN_GRENS");
  assert.equal(bots.exit.verdict, "GEEN_POSITIE");
  assert.equal(bots.shill.verdict, "GEEN_HYPE");
  assert.equal(bots.signal.verdict, "WEBHOOK_UIT");
  assert.equal(bots.journal.verdict, "VASTGELEGD");
  assert.equal(buildSpotlight(agents).id, "sniper", "a confirmed setup outranks routine bots");
});

test("CHIEF gets the seven-day BTC change and daily volatility from closed daily candles", () => {
  const closes = [100, 105, 103, 108, 110, 106, 112, 114];
  const candles = closes.map((close, index) => ({ timestamp: NOW - (closes.length - index) * 86400000, open: close, high: close, low: close, close, volume: 1 }));
  const week = summarizeBtcWeek(candles);
  assert.equal(week.days, 7);
  assert.equal(week.changePct, 14);
  assert.equal(week.samples, 7);
  assert.ok(week.volatilityPct > 0 && week.volatilityPct < 10);
  assert.equal(summarizeBtcWeek(candles.slice(0, 7)), null, "eight daily closes are needed");

  const chief = byId(evaluateAgents(makeContext({ btcWeek: week }))).chief;
  const finding = (label) => chief.findings.find((entry) => entry.label === label);
  assert.equal(finding("BTC 7 dagen").value, "+14,00%");
  assert.match(finding("Volatiliteit 7d").value, /per dag/);
  assert.match(chief.summary, /7 dagen \+14,00%/);
});

test("RISK vetoes blocked entries and RUG and SHILL warn about weak or hot markets", () => {
  const blockedPlanner = makeContext({ planner: { verdict: "rebuilding", ready: false, lastAt: NOW - 30000 } });
  assert.equal(byId(evaluateAgents(blockedPlanner)).risk.status, "VETO");
  assert.match(byId(evaluateAgents(blockedPlanner)).risk.headline, /minuutplanner/i);

  const noLedger = byId(evaluateAgents(makeContext({ ledgerReadOk: false })));
  assert.equal(noLedger.risk.status, "VETO");
  assert.match(noLedger.risk.headline, /papierregister niet leesbaar/);
  assert.match(noLedger.risk.nextSteps[0], /papierregister/i);
  const noStore = byId(evaluateAgents(makeContext({ ledgerReadOk: false, storage: { configured: false } }))).risk;
  assert.match(noStore.nextSteps[0], /Upstash Redis/);
  assert.match(byId(evaluateAgents(blockedPlanner)).risk.nextSteps[0], /6 vertrouwde minuutoproepen/);
  const wideSpread = baseMarkets().map((row) => row.symbol === "SOL" ? { ...row, spreadPct: 0.9 } : row);
  assert.match(byId(evaluateAgents(makeContext({ markets: wideSpread }))).risk.nextSteps.join(" "), /spread onder 0,5%/);

  const dailyLoss = healthyLedger({ initialCash: 5, cash: 4.8, realized: -0.2, events: [{ type: "closed", at: NOW - 60000, net: -0.2 }] });
  const lossAgents = byId(evaluateAgents(makeContext({ ledger: dailyLoss })));
  assert.equal(lossAgents.risk.status, "VETO");
  assert.match(lossAgents.risk.headline, /dagverliesgrens bereikt/);

  const hot = baseMarkets().map((row) => row.symbol === "SOL"
    ? { ...row, change24h: 12.5, spreadPct: 1.4, rangePct: 31 } : row);
  const thinBook = { ...healthyBook, depth2pct: 1200 };
  const risky = byId(evaluateAgents(makeContext({ markets: hot, orderBook: thinBook })));
  assert.equal(risky.rug.status, "ALERT");
  assert.match(risky.rug.headline, /zeer wijde spread/);
  assert.equal(risky.shill.status, "HYPE_ALERT");
  assert.match(risky.shill.headline, /Niet najagen/);
  assert.equal(risky.risk.status, "VETO", "a spread above 0.5% also blocks the selected market");
});

test("EXIT, SIGNAL and JOURNAL follow the live paper, inbox and research state", () => {
  const winMarkets = baseMarkets().map((row) => row.symbol === "SOL"
    ? makeMarket("SOL", { bid: 56, change24h: 3.5, volumeQuote: 8_000_000, spreadPct: 0.03 }) : row);
  const units = 5 / (50 * 1.005);
  const open = healthyLedger({ cash: 0, position: { symbol: "SOL", entry: 50, stop: 49, target: 55, units, allocation: 5, openedAt: NOW - 3600000, publishedAt: NOW - 7200000 } });
  const winner = byId(evaluateAgents(makeContext({ ledger: open, markets: winMarkets }))).exit;
  assert.equal(winner.status, "TARGET");
  assert.match(winner.headline, /heeft het doel/);

  const lossMarkets = baseMarkets().map((row) => row.symbol === "SOL"
    ? makeMarket("SOL", { bid: 48.5, change24h: 3.5, volumeQuote: 8_000_000, spreadPct: 0.03 }) : row);
  const loser = byId(evaluateAgents(makeContext({ ledger: open, markets: lossMarkets }))).exit;
  assert.equal(loser.status, "ALERT");
  assert.match(loser.headline, /op of onder de stop/);

  const accepted = evaluateAgents(makeContext({
    signals: { configured: true, inbox: { signals: [{ symbol: "ETH", direction: "LONG", strategy: "ema_cross_v1", status: "ACCEPTED", reason: "ok", action: "WATCH" }], seen: [] }, audit: { ok: true, entries: 1, brokenAt: null } }
  }));
  assert.equal(byId(accepted).signal.status, "WATCHING");
  assert.match(byId(accepted).signal.headline, /ETH LONG/);
  assert.match(byId(accepted).signal.headline, /WATCH/);

  const unreadable = byId(evaluateAgents(makeContext({
    ledgerReadOk: false, signals: { configured: true, readOk: false, inbox: { signals: [], seen: [] }, audit: { ok: true, entries: 0, brokenAt: null } }
  }))).signal;
  assert.equal(unreadable.status, "WAITING");
  assert.match(unreadable.headline, /niet leesbaar/);

  const broken = byId(evaluateAgents(makeContext({
    signals: { configured: true, inbox: { signals: [], seen: [] }, audit: { ok: false, entries: 2, brokenAt: 2 } }
  }))).signal;
  assert.equal(broken.status, "ALERT");
  assert.match(broken.headline, /gebroken bij regel 2/);

  const report = {
    generatedAt: new Date(NOW).toISOString(), series: { "BTC:5m": {} },
    funnel: { kept: 1, review: 2, rejected: 26 }, experiment: { trialsTotal: 532404 }, holdout: { examined: 241 }
  };
  const journalBot = byId(evaluateAgents(makeContext({ strategyReport: report }))).journal;
  assert.match(journalBot.headline, /532\.404 proeven/);
  assert.ok(journalBot.findings.some((finding) => finding.label === "Strategie-gate" && finding.value === "1 KEEP / 2 REVIEW / 26 REJECT"));
});

test("the journal only records meaningful decisions, keeps evidence and stays bounded", () => {
  const agents = evaluateAgents(makeContext());
  const first = updateJournal(null, agents, NOW);
  assert.equal(first.changed, true);
  assert.equal(first.changes.length, 10);
  assert.equal(first.journal.entries.length, 10);
  assert.equal(first.changes[0].agentId, "chief");
  assert.match(first.changes[0].evidence, /BTC 24 uur/);
  assert.ok(first.changes.every((entry) => typeof entry.reason === "string" && entry.reason.length > 0));
  const calm = updateJournal(first.journal, agents, NOW + 20000);
  assert.equal(calm.changed, false);
  assert.equal(calm.changes.length, 0);
  assert.equal(calm.journal.entries.length, 10);

  const tick = agents.map((agent) => ({ ...agent }));
  tick[1].headline = "Kans gezien: ETH/EUR +2,90% met €9,0 mln volume.";
  const quiet = updateJournal(first.journal, tick, NOW + 40000);
  assert.equal(quiet.changed, false, "a changed headline with new prices is not a new decision");
  assert.equal(quiet.journal.entries.length, 10);

  const changedAgents = agents.map((agent) => ({ ...agent }));
  changedAgents[1] = { ...changedAgents[1], verdict: "GEEN_KANS", status: "SCANNING", reason: "GEEN_KANS",
    headline: "Geen nieuwe kans: geen munt met gezonde stijging en volume." };
  const one = updateJournal(first.journal, changedAgents, NOW + 40000);
  assert.equal(one.changes.length, 1);
  assert.equal(one.changes[0].agentId, "scout");
  assert.equal(one.changes[0].reason, "GEEN_KANS");
  assert.match(one.changes[0].evidence, /Gescande markten/);

  const flip = updateJournal(one.journal, agents, NOW + 50000);
  assert.equal(flip.changed, false, "a quick return to the same state is not logged again");
  const later = updateJournal(one.journal, agents, NOW + 40000 + JOURNAL_REPEAT_COOLDOWN_MS);
  assert.equal(later.changed, true, "the same state is logged again after the cooldown");
  assert.equal(later.changes.length, 1);

  let journal = later.journal;
  for (let index = 0; index < JOURNAL_MAX_ENTRIES + 15; index++) {
    changedAgents[0] = { ...agents[0], verdict: `TEST_${index}`, reason: `TEST_${index}`, headline: `Bordmelding ${index}` };
    journal = updateJournal(journal, changedAgents, NOW + 100000 + index * 1000).journal;
  }
  assert.equal(journal.entries.length, JOURNAL_MAX_ENTRIES);
  assert.equal(normalizeJournal(journal).entries.length, JOURNAL_MAX_ENTRIES);
  assert.ok(Object.keys(journal.recent).length <= 80);
});

test("market rows, order book, trades, EMA and portfolio are computed from raw live data", () => {
  const rows = normalizeMarketRows([
    { market: "SOL-EUR", base: "SOL", bid: "100", ask: "100.1", last: "100.05", open: "95", high: "101", low: "94", volumeQuote: "5000000", timestamp: String(NOW - 5000) },
    { market: "OLD-EUR", base: "OLD", bid: "1", ask: "1.01", last: "1", open: "1", timestamp: String(NOW - 3600000) },
    { market: "ETH-BTC", base: "ETH", bid: "0.05", ask: "0.051", last: "0.05", open: "0.05", timestamp: String(NOW - 5000) },
    { market: "BAD-EUR", base: "BAD", bid: "2", ask: "1", timestamp: String(NOW) }
  ], [{ market: "OLD-EUR", status: "halted" }], NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].symbol, "SOL");
  assert.ok(Math.abs(rows[0].change24h - (100.05 / 95 - 1) * 100) < 1e-9);
  assert.equal(rows[0].stale, false);

  const book = summarizeOrderBook({ bids: [["100", "1"], ["90", "5"]], asks: [["101", "1"], ["120", "5"]] }, NOW);
  assert.equal(book.available, true);
  assert.equal(book.imbalancePct < 0, true);
  assert.equal(book.largestAsk.value, 600);
  assert.equal(book.depth2pct, 201, "levels outside 2% are excluded from depth");
  assert.deepEqual(book.asks.map((row) => row.price), [120, 101], "asks are displayed from high to low");
  assert.equal(book.bids[0].cumulative, 100);
  assert.equal(book.bids[1].cumulative, 550);

  const trades = summarizeTrades([
    { price: "10", amount: "2", side: "sell", timestamp: NOW - 2000 },
    { price: "11", amount: "3", side: "buy", timestamp: NOW - 1000 },
    { price: "12", amount: "1", side: "buy", timestamp: NOW - 500 }
  ], NOW);
  assert.equal(trades.count, 3);
  assert.equal(trades.buyValue, 45);
  assert.equal(trades.sellValue, 20);
  assert.equal(trades.netFlow, 25);
  assert.equal(trades.trades[0].price, 12, "newest trade comes first");
  assert.equal(trades.largest.value, 33);

  assert.deepEqual(emaSeries([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  const flat = buildPortfolio(healthyLedger(), new Map(), NOW);
  assert.equal(flat.equity, 5);
  assert.equal(flat.stack, 0);
  assert.equal(flat.netPnl, 0);
  assert.equal(flat.curve.length, 2);
  const open = buildPortfolio(healthyLedger({ cash: 0, position: { symbol: "SOL", entry: 50, stop: 49, target: 55, units: 0.1, allocation: 5, openedAt: NOW } }), new Map([["SOL", makeMarket("SOL", { bid: 55, spreadPct: 0.03 })]]), NOW);
  assert.ok(open.equity > 5);
  assert.equal(open.position.mark, 55);
  assert.ok(Math.abs(open.hardStopPct - 2) < 1e-9);
  assert.ok(open.stack > 0);
});
