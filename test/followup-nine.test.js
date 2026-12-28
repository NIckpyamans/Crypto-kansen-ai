import test from "node:test";
import assert from "node:assert/strict";
import { classifyTimeframes, updateSetupStudy, setupStudySummary, HORIZONS } from "../lib/setup-study.js";
import { buildCoinDossiers, updateCoinDossierTracking, summarizeCoinDossiers } from "../lib/coin-dossiers.js";
import { evaluateAgents } from "../lib/agents.js";
import { buildConsensus } from "../lib/consensus.js";
import { buildAdvice } from "../lib/bot-advice.js";
import { cronAlertItems, URGENT_KINDS } from "../lib/alert-delivery.js";
import { buildScanChecklist } from "../lib/scan-checklist.js";
import { buildDeskExtras } from "../lib/desk-extras.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const MIN = 60000, HOUR = 60 * MIN;
const round2 = (value) => Math.round(value * 100) / 100;

function bars(ms, { count = 24, close = 103, volume = 30 } = {}) {
  return Array.from({ length: count }, (_, index) => {
    const last = index === count - 1;
    return { timestamp: NOW - (count - index) * ms,
      open: last ? 100 : 100, high: last ? close + .5 : 101, low: last ? 99 : 99,
      close: last ? close : 100, volume: last ? volume : 10 };
  });
}

const technicalUp = {
  available: true, aligned: true, structure: true, volumeConfirmed: true,
  fiveMinute: { available: true, bullish: true, rsi: 58, volumeRatio: 1.8, close: 101, ema20: 99, ema50: 98 },
  fifteenMinute: { available: true, bullish: true, close: 103, ema20: 99, ema50: 98, rsi: 60, volumeRatio: 2, breakout: true },
  oneHour: { available: true, close: 103, ema20: 99, ema50: 98, rsi: 61, volumeRatio: 2, breakout: true, bullish: true },
  fourHour: { available: true, close: 103, ema20: 99, ema50: 98, rsi: 61, volumeRatio: 2, breakout: true, bullish: true },
  oneDay: { available: true, close: 105, ema20: 99, ema50: 95, rsi: 60, volumeRatio: 1 }
};
const techForTimeframes = {
  ...technicalUp,
  fiveMinute: { available: false, reason: "source_unavailable" },
  fifteenMinute: { available: true, ema20: 99, ema50: 98, close: 103, retest: true },
  oneHour: { available: true, ema20: 99, ema50: 98, close: 103 },
  fourHour: { available: true, ema20: 99, ema50: 98, close: 103 },
  oneDay: { available: true, ema20: 99, ema50: 95, close: 105 }
};

function multiFrameSignal() {
  return classifyTimeframes({ fiveMinute: [], fifteenMinute: bars(15 * MIN), oneHour: bars(HOUR), fourHour: bars(4 * HOUR) },
    techForTimeframes, NOW);
}

test("herkent patronen op 15m, 1u en 4u, toont samenloop en valt bij ontbrekende 5m terug op hoger timeframe", () => {
  const signal = multiFrameSignal();
  assert.ok(signal, "higher timeframe signal exists without 5m candles");
  assert.equal(signal.primaryFrame, "15m");
  assert.equal(signal.fallback.used, true);
  assert.equal(signal.fallback.frame, "15m");
  assert.ok(signal.setups.includes("breakout"));
  assert.ok(signal.frames["15m"] && signal.frames["1u"] && signal.frames["4u"]);
  const confluence = signal.confluence.find((row) => row.key === "breakout");
  assert.ok(confluence && confluence.frames.includes("15m") && confluence.frames.includes("1u"), "breakout counts across timeframes");
});

test("meet patronen prospectief op alle gevolgde munten, per regime en timeframe, inclusief 72u na kosten", () => {
  assert.deepEqual([...HORIZONS], [1, 4, 24, 72]);
  const signal = multiFrameSignal();
  const quote = { at: NOW, bid: 99, ask: 100 };
  const market = { health: { entryReady: true, scanMode: "market" }, regime: "risk-off",
    quotes: { ETH: quote }, tracked: { ETH: { setupStudy: signal, quote } }, candidates: [] };
  const study = updateSetupStudy(null, market, NOW);
  assert.equal(study.observations.length, 1, "a tracked coin without top-3 candidacy is measured too");
  assert.equal(study.observations[0].symbol, "ETH");
  assert.equal(study.observations[0].primaryFrame, "15m");
  assert.equal(study.observations[0].regime, "risk-off");
  assert.equal(study.observations[0].frames.length, 3);
  const bid = 110, ask = 111;
  updateSetupStudy(study, { quotes: { ETH: { at: NOW + 72 * HOUR, bid, ask } } }, NOW + 72 * HOUR);
  const expected = 100 * ((bid * (1 - 0.005)) / (quote.ask * (1 + 0.005)) - 1);
  assert.ok(Math.abs(study.observations[0].h72 - expected) < 1e-9);
  const summary = setupStudySummary(study);
  assert.equal(summary.horizons.at(-1), 72);
  assert.equal(summary.baseline[72].count, 1);
  assert.equal(summary.frames["15m"][72].count, 1);
  assert.equal(summary.regimes["risk-off"][72].count, 1);
  assert.equal(summary.patterns.hammer[72].count, 0);
  assert.ok(summary.feeRoundTripPct === 1);
});

test("dossier bewaart patronen per timeframe, samenloop, terugval en meet 72u-uitkomst", () => {
  const signal = multiFrameSignal();
  const quote = { at: NOW, bid: 99, ask: 100 };
  const market = (now, q) => ({ regime: "risk-off", quotes: { ETH: q },
    tracked: { ETH: { setupStudy: signal, technical: technicalUp, quote: q } },
    universeMarkets: [{ symbol: "ETH", price: (q.bid + q.ask) / 2, change24h: 1, spreadPct: 0.05, volumeQuote: 1000000 }],
    candidatePool: [] });
  const first = buildCoinDossiers({ market: market(NOW, quote), now: NOW, source: "scan" });
  const eth = first.items.ETH;
  assert.equal(eth.fallback.frame, "15m");
  assert.ok(eth.patternsByFrame["15m"].setups.includes("breakout"));
  assert.ok(eth.confluence.some((row) => row.key === "breakout" && row.frames.length >= 2));
  assert.match(eth.readout, /terugval|5m ontbreekt/);
  const laterQuote = { at: NOW + 72 * HOUR, bid: 110, ask: 111 };
  const second = buildCoinDossiers({ market: market(NOW + 72 * HOUR, laterQuote), now: NOW + 72 * HOUR, source: "scan" });
  const initialTracked = updateCoinDossierTracking(null, first, { events: [], now: NOW });
  const tracked = updateCoinDossierTracking(initialTracked, second, { events: [], now: NOW + 72 * HOUR });
  const summary = summarizeCoinDossiers(tracked, { now: NOW + 72 * HOUR });
  const expected72 = (110.5 / 99.5 - 1) * 100;
  assert.ok(Math.abs(summary.outcomes.avg72u - expected72) < 0.05);
  assert.ok(summary.items[0].outcomes.summary.avg72u > 10);
  assert.equal(summary.patterns.fallback, 1);
});

function baseMarket(symbol, change24h, extra = {}) {
  const bid = 100, spreadPct = extra.spreadPct ?? 0.03;
  const ask = bid * (1 + spreadPct / 100), price = (bid + ask) / 2;
  return { symbol, market: `${symbol}-EUR`, bid, ask, mid: price, price, open: price / (1 + change24h / 100),
    high: price * 1.02, low: price * 0.98, change24h, rangePct: 5, spreadPct, volumeQuote: 5_000_000,
    timestamp: NOW - 5000, stale: false, ...extra };
}

function agentContext(overrides = {}) {
  const markets = overrides.markets || [baseMarket("BTC", 1.5), baseMarket("ETH", 2), baseMarket("SOL", 3)];
  return {
    now: NOW, selected: "SOL", selectedMarket: markets.find((row) => row.symbol === "SOL"),
    markets, technical: technicalUp,
    orderBook: { available: true, depth2pct: 500000, bidValue: 600000, askValue: 400000, imbalancePct: 20,
      largestBid: { price: 1, size: 10, value: 5000 }, largestAsk: { price: 1.1, size: 5, value: 3000 } },
    flow: { available: true, count: 30, netFlow: 1000 }, portfolio: { position: null, pending: null },
    governor: { allowed: true, openPositions: 0, rules: { maxPositions: 1 }, dailyLoss: 0, totalLoss: 0, checks: {} },
    planner: { ready: true, streak: 12, lastAt: NOW - 30000 }, ledgerReadOk: true, ledger: { paused: false }, mode: "paper",
    signals: { configured: false, inbox: { signals: [], seen: [] }, audit: { ok: true, entries: 0, brokenAt: null } },
    strategyReport: null, journal: null, ...overrides
  };
}

const byId = (agents) => Object.fromEntries(agents.map((agent) => [agent.id, agent]));

const bearishDossier = {
  items: [{ symbol: "SOL", verdict: "wacht", verdictLabel: "wacht", bearish: true, emaBreak: false,
    patterns: ["bearishEngulfing"], setups: [], patternsByFrame: { "1h": { setups: [], patterns: ["bearishEngulfing"] } },
    confluence: [], readout: "1u: bearish engulfing", needed: ["volume"], conditions: [], dataQuality: { status: "compleet" } }],
  botBriefs: {}
};
const profitPortfolio = {
  position: { symbol: "SOL", entry: 50, stop: 49, target: 55, mark: 52, units: 1, allocation: 5,
    openedAt: NOW - HOUR, openPnlPct: 4 },
  pending: null
};

test("bots wegen dossierpatronen vóór hun oordeel en EXIT beschermt winst bij bearish patroon of EMA-breuk", () => {
  const sniper = byId(evaluateAgents(agentContext({ coinDossiers: bearishDossier }))).sniper;
  assert.equal(sniper.status, "WAITING");
  assert.match(sniper.reason, /bearish/);
  assert.ok(sniper.findings.some((row) => row.label === "Patronen" && /bearish/.test(row.value)));
  const exit = byId(evaluateAgents(agentContext({ coinDossiers: bearishDossier, portfolio: profitPortfolio }))).exit;
  assert.equal(exit.verdict, "TRENDBRAAK");
  assert.equal(exit.status, "WATCHING");
  assert.match(exit.headline, /winst|bearish/i);
  const agents = evaluateAgents(agentContext({ coinDossiers: bearishDossier, portfolio: profitPortfolio }));
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const { advice } = buildAdvice({ agents, consensus, markets: agentContext().markets, selected: "SOL",
    selectedMarket: agentContext().selectedMarket, portfolio: profitPortfolio, now: NOW });
  assert.equal(advice.verdict, "VERKOOP");
  assert.equal(advice.sellAdvices[0].advice, "VERKOOP");
  assert.equal(advice.sellAdvices[0].urgency, "beschermen");
});

test("risk-off onderdrukt koopsignalen in SCOUT, consensus en REGIE zonder de paperbotregels te wijzigen", () => {
  const markets = [baseMarket("BTC", -3), baseMarket("ETH", -1), baseMarket("ADA", -1.5), baseMarket("SOL", 2)];
  const ctx = agentContext({ markets, selectedMarket: markets.find((row) => row.symbol === "SOL") });
  const agents = evaluateAgents(ctx);
  const bots = byId(agents);
  assert.equal(bots.chief.verdict, "RISK_OFF");
  assert.equal(bots.scout.verdict, "ONDERDRUKT");
  assert.match(bots.scout.headline, /Risk-off/);
  assert.ok(bots.chief.findings.some((row) => row.label.startsWith("Relatieve sterkte")));
  const consensus = buildConsensus(agents, { selected: "SOL" });
  assert.equal(consensus.verdict, "CAUTION");
  assert.match(consensus.title, /Risk-off/);
  const { advice } = buildAdvice({ agents, consensus, markets, selected: "SOL", selectedMarket: ctx.selectedMarket,
    portfolio: { position: null, pending: null }, now: NOW });
  assert.notEqual(advice.verdict, "KOOP");
  assert.equal(advice.buyAdvices[0].advice, "WACHT");
  assert.equal(advice.marketRegime.riskOff, true);
  assert.ok(advice.buyAdvices.every((row) => row.advice !== "KOOP"));
});

test("cron pusht bijna-klare setup, publicatie en intrekken/verlopen eenmalig", () => {
  for (const kind of ["setup_ready", "paper_published", "setup_retracted"]) assert.ok(URGENT_KINDS.includes(kind));
  const first = cronAlertItems({ coinDossiers: { updatedAt: NOW, items: { SOL: { symbol: "SOL", verdict: "wacht", paperbotLink: null } } } },
    { now: NOW, env: {} });
  assert.equal(first.items.some((item) => ["setup_ready", "paper_published", "setup_retracted"].includes(item.kind)), false);
  const readyState = { alertState: first.alertState, events: [], coinDossiers: { updatedAt: NOW + 60000, items: {
    SOL: { symbol: "SOL", verdict: "wacht-op-papiercontrole", readout: "15m: uitbraak", fallback: { used: true, frame: "15m" },
      paperbotLink: { decision: "published", at: NOW + 60000 }, paperbot: { confirmed: true }, plan: { entry: 100 } } } } };
  const second = cronAlertItems(readyState, { now: NOW + 120000, env: {} });
  assert.ok(second.items.some((item) => item.kind === "setup_ready" && /bijna klaar/i.test(item.title)));
  assert.ok(second.items.some((item) => item.kind === "paper_published" && /gepubliceerd/i.test(item.title)));
  const retractedState = { alertState: second.alertState, events: [], coinDossiers: { updatedAt: NOW + 180000, items: {
    SOL: { symbol: "SOL", verdict: "wacht", needed: ["volume"], paperbotLink: { decision: "expired", at: NOW + 180000 },
      paperbot: { confirmed: false } } } } };
  const third = cronAlertItems(retractedState, { now: NOW + 240000, env: {} });
  assert.equal(third.items.filter((item) => item.kind === "setup_retracted").length, 1);
  assert.match(third.items.find((item) => item.kind === "setup_retracted").title, /verlopen|ingetrokken/i);
});

test("controlelijst per scan toont data, gaten, leeftijd, spread en meldingslatentie", () => {
  const market = { health: { ok: true, entryReady: true, scanMode: "market", checkedAt: NOW - 12000, failedFrames: ["15m"] },
    selectedMarket: { symbol: "BTC", spreadPct: 0.45 },
    universeMarkets: [{ symbol: "BTC", spreadPct: 0.45 }, { symbol: "ETH", spreadPct: 0.05 }],
    quotes: { BTC: { at: NOW - 5000, bid: 100, ask: 101 } },
    coinDossiers: { items: { ETH: { symbol: "ETH", dataQuality: { status: "datagat" } } } } };
  const checklist = buildScanChecklist({ market, state: {}, now: NOW,
    alertItems: [{ kind: "setup_ready", at: NOW - 8000 }],
    delivery: { channels: { ntfy: true }, sent: [{ channel: "ntfy" }], failed: [] } });
  assert.deepEqual(checklist.checks.map((row) => row.key), ["data", "gaps", "age", "spread", "delivery"]);
  assert.equal(checklist.checks.find((row) => row.key === "data").status, "ok");
  assert.equal(checklist.checks.find((row) => row.key === "gaps").status, "fail");
  assert.equal(checklist.checks.find((row) => row.key === "spread").status, "warn");
  assert.equal(checklist.latencyMs, 8000);
  assert.equal(checklist.ageMs, 12000);
  assert.match(checklist.checks.find((row) => row.key === "delivery").detail, /oudste melding 8 s/);
  assert.equal(checklist.ok, false);
  assert.equal(checklist.status, "fail");
});

test("de vaste beslisregel koppelt proefvarianten en patroonmetingen aan een aparte papieren proef", () => {
  const signal = multiFrameSignal();
  const quote = { at: NOW, bid: 99, ask: 100 };
  const study = updateSetupStudy(null, { health: { entryReady: true, scanMode: "market" }, regime: "risk-on",
    quotes: { ETH: quote }, tracked: { ETH: { setupStudy: signal, quote } }, candidates: [] }, NOW);
  const extras = buildDeskExtras({ patternStudy: setupStudySummary(study), now: NOW });
  assert.equal(extras.decisionGate.officialRulesUnchanged, true);
  assert.match(extras.decisionGate.rule, /30 afgesloten trades/);
  assert.match(extras.decisionGate.rule, /95%-band/);
  assert.equal(extras.decisionGate.patterns.observations, 1);
  assert.equal(extras.decisionGate.readyToReview, false);
  assert.match(extras.decisionGate.note, /nooit automatisch/i);
  assert.equal(extras.patternStudy.baseline[4] !== undefined, true);
});
