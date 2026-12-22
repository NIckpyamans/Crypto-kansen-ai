import test from "node:test";
import assert from "node:assert/strict";
import { buildAdvice, normalizeAdviceLog, updateAdviceLog, ADVICE_LOG_MAX_POINTS } from "../lib/bot-advice.js";
import { buildConsensus } from "../lib/consensus.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const IDS = ["chief", "scout", "rug", "whale", "sniper", "risk", "exit", "shill", "signal", "journal"];
const BASE = {
  chief: { status: "BRIEFING", verdict: "RISK_ON", tone: "positive", headline: "Risk-on: BTC +2,0%", symbol: "SOL" },
  scout: { status: "SCANNING", verdict: "KANS", tone: "positive", headline: "Kans gezien: SOL/EUR +3,5%", symbol: "SOL" },
  rug: { status: "CHECKING", verdict: "SCHOON", tone: "positive", headline: "Schoon: SOL/EUR", symbol: "SOL" },
  whale: { status: "READING", verdict: "BID_HEAVY", tone: "positive", headline: "Kopers zwaarder", symbol: "SOL" },
  sniper: { status: "READY", verdict: "SETUP_KLAAR", tone: "positive", headline: "Setup bevestigd in SOL/EUR", symbol: "SOL" },
  risk: { status: "OK", verdict: "BINNEN_GRENS", tone: "positive", headline: "Binnen grenzen", symbol: "SOL", nextSteps: ["Volg EXIT en de paperbot."] },
  exit: { status: "IDLE", verdict: "GEEN_POSITIE", tone: "neutral", headline: "Geen open positie", symbol: "SOL" },
  shill: { status: "CALM", verdict: "GEEN_HYPE", tone: "positive", headline: "Geen hype", symbol: "SOL" },
  signal: { status: "IDLE", verdict: "WEBHOOK_UIT", tone: "neutral", headline: "Webhook staat uit", symbol: "SOL" },
  journal: { status: "RECORDING", verdict: "VASTGELEGD", tone: "neutral", headline: "Journaal actief", symbol: "SOL" }
};

function makeAgents(overrides = {}) {
  return IDS.map((id) => {
    const base = { ...BASE[id], ...(overrides[id] || {}) };
    return { id, name: id.toUpperCase(), color: "#60a5fa", role: `${id}-rol`, character: "karakter", summary: "samenvatting",
      findings: [{ key: "k", label: "Label", value: "Waarde", tone: "neutral" }], ...base };
  });
}

const markets = [
  { symbol: "SOL", bid: 54, ask: 54.02, mid: 54.01, price: 54.01, change24h: 3.5, spreadPct: 0.03, volumeQuote: 8_000_000 },
  { symbol: "ETH", bid: 1380, ask: 1381, mid: 1380.5, price: 1380.5, change24h: 2.2, spreadPct: 0.07, volumeQuote: 20_000_000 }
];
const pendingPortfolio = { position: null, pending: { symbol: "SOL", entryLow: 53.8, entry: 54, stop: 53.51, target: 56.7, expiresAt: NOW + 600000 } };
const scoutResearch = { items: [
  { rank: 1, symbol: "SOL", market: markets[0], complete: true, checks: { orderboek: true },
    technical: { hour: { available: true, trend: true, aboveEma20: true }, aligned: true }, orderBook: { imbalancePct: 15 }, flow: { netFlow: 500 } }
] };

test("REGIE turns a confirmed setup into a paper-only buy advice with levels and all ten inputs", () => {
  const agents = makeAgents();
  const consensus = buildConsensus(agents, { selected: "SOL" });
  assert.equal(consensus.verdict, "CONFIRMED");
  const { advice, log, changed } = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: pendingPortfolio, scoutResearch, collaboration: { coordinator: { verdict: "SAMEN_KLAAR", headline: "ORKEST: eens." } }, now: NOW });
  assert.equal(changed, true);
  assert.equal(log.points.length, 1);
  assert.equal(advice.verdict, "KOOP");
  assert.equal(advice.orderPlaced, false);
  assert.equal(advice.readOnly, true);
  assert.equal(advice.advisor.name, "REGIE");
  assert.equal(advice.inputs.length, 10);
  assert.equal(advice.sellAdvices.length, 0);
  assert.match(advice.sellNote, /Geen open positie/);
  const buy = advice.buyAdvices[0];
  assert.equal(buy.advice, "KOOP");
  assert.equal(buy.symbol, "SOL");
  assert.ok(buy.score >= 65 && buy.score <= 100);
  assert.ok(buy.confidence > 0);
  assert.equal(buy.levels.source, "paperbot-koopzone");
  assert.equal(buy.levels.stop, 53.51);
  assert.equal(buy.levels.target, 56.7);
  assert.match(buy.note, /REGIE plaatst zelf geen order/);
  assert.ok(advice.inputs.some((row) => row.id === "risk" && row.stance === "support" && row.contribution === "steunt"));

  const again = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: pendingPortfolio, scoutResearch, previous: log, now: NOW + 20000 });
  assert.equal(again.changed, false, "the same advice within the cooldown does not add a history point");
  assert.equal(again.advice.history.length, 1);
});

test("REGIE advises a paper sell when EXIT reports the stop or target and ranks SCOUT candidates separately", () => {
  const agents = makeAgents();
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const portfolio = { position: { symbol: "SOL", entry: 54, stop: 53.51, target: 56.7, mark: 53.4, openPnl: -0.6, openPnlPct: -1.1 }, pending: null };
  const sell = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio, now: NOW });
  assert.equal(sell.advice.verdict, "VERKOOP");
  assert.equal(sell.advice.side, "verkoop");
  assert.equal(sell.advice.sellAdvices[0].advice, "VERKOOP");
  assert.equal(sell.advice.sellAdvices[0].urgency, "nu");
  assert.equal(sell.advice.sellAdvices[0].levels.source, "paperbot-positie");
  assert.equal(sell.advice.buyAdvices[0].advice, "WACHT", "no second buy while a position is open");

  const exitAlert = makeAgents({ exit: { status: "ALERT", verdict: "STOP_ZONE", tone: "negative", headline: "SOL/EUR: biedprijs ligt op of onder de stop." } });
  const alertConsensus = buildConsensus(exitAlert, { selected: "SOL" });
  const sellAlert = buildAdvice({ agents: exitAlert, consensus: alertConsensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio, now: NOW });
  assert.equal(sellAlert.advice.verdict, "VERKOOP");
  assert.match(sellAlert.advice.headline, /verkoopadvies voor SOL\/EUR/);

  const withCandidate = { items: [scoutResearch.items[0], { rank: 2, symbol: "ETH", market: markets[1], complete: true, checks: { orderboek: true, "1u": true },
    technical: { hour: { available: true, trend: true, aboveEma20: true }, aligned: true }, orderBook: { imbalancePct: 20 }, flow: { netFlow: 900 } }] };
  const { advice } = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: pendingPortfolio, scoutResearch: withCandidate, now: NOW });
  const eth = advice.buyAdvices.find((row) => row.symbol === "ETH");
  assert.ok(eth);
  assert.equal(eth.advice, "KOOPKANDIDAAT");
  assert.equal(eth.evidence, "SCOUT-onderzoek");
  assert.match(eth.summary, /Alleen SCOUT-onderzoek/);
});

test("a RISK veto blocks the buy advice and the history log stays bounded", () => {
  const agents = makeAgents({ risk: { status: "VETO", verdict: "VETO", tone: "warning", headline: "Nieuwe instap geblokkeerd: minuutplanner nog niet klaar.", nextSteps: ["Controleer de minuutplanner."] } });
  const consensus = buildConsensus(agents, { selected: "SOL" });
  assert.equal(consensus.verdict, "BLOCKED");
  const { advice, log, changed } = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: { position: null, pending: null }, now: NOW });
  assert.equal(changed, true);
  assert.equal(advice.verdict, "GEBLOKKEERD");
  assert.equal(advice.buyAdvices[0].advice, "GEBLOKKEERD");
  assert.ok(advice.buyAdvices[0].score <= 35);
  assert.equal(advice.orderPlaced, false);
  assert.match(advice.headline, /geen koopadvies/);
  const many = normalizeAdviceLog({ points: Array.from({ length: ADVICE_LOG_MAX_POINTS + 20 }, (_, index) => ({
    at: NOW - (ADVICE_LOG_MAX_POINTS + 20 - index) * 1000, verdict: "WACHT", side: null, symbol: "SOL", score: 50, confidence: 10 })) });
  assert.equal(many.points.length, ADVICE_LOG_MAX_POINTS);
  const next = updateAdviceLog(log, { verdict: "KOOP", side: "buy", symbol: "SOL", score: 75, confidence: 70 }, NOW + 60000);
  assert.equal(next.changed, true);
  assert.equal(next.log.points.length, 2);
});
