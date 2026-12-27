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

test("REGIE lets proven track-record weighting change its advice and keeps its own position room", () => {
  const agents = makeAgents();
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const base = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: pendingPortfolio, now: NOW }).advice;
  const weighted = { provenCount: 1, verdict: "BEZWAAR", horizon: "4h", counts: { support: 4, block: 1, caution: 1, wait: 2 } };
  const bearish = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: pendingPortfolio, now: NOW, weightedConsensus: weighted }).advice;
  assert.equal(bearish.verdict, "KOOPKANDIDAAT");
  assert.equal(bearish.buyAdvices[0].advice, "KOOPKANDIDAAT");
  assert.equal(bearish.learning.downgraded, true);
  assert.ok(bearish.score < base.score);
  const supportive = { provenCount: 1, verdict: "STEUN", horizon: "4h", counts: { support: 7, block: 0, caution: 0, wait: 2 } };
  const bullish = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: pendingPortfolio, now: NOW, weightedConsensus: supportive }).advice;
  assert.equal(bullish.verdict, "KOOP");
  assert.ok(bullish.buyAdvices[0].score >= base.buyAdvices[0].score);

  const vetoAgents = makeAgents({ risk: { status: "VETO", verdict: "VETO", tone: "warning", reason: "max_positions",
    headline: "Nieuwe instap geblokkeerd: maximaal aantal posities bereikt.", nextSteps: ["Wacht tot EXIT de positie sluit."] } });
  const vetoConsensus = buildConsensus(vetoAgents, { selected: "SOL" });
  assert.equal(vetoConsensus.verdict, "BLOCKED");
  const paperPosition = { position: { symbol: "BTC", entry: 100, stop: 99, target: 105 }, pending: null };
  const room = buildAdvice({ agents: vetoAgents, consensus: vetoConsensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: paperPosition, now: NOW, regiePositions: 1 }).advice;
  assert.equal(room.verdict, "KOOP", "the paperbot position veto does not block the 3-position REGIE practice");
  assert.equal(room.regieRisk.paperbotPositionOnlyVeto, true);
  const full = buildAdvice({ agents: vetoAgents, consensus: vetoConsensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: paperPosition, now: NOW, regiePositions: 3 }).advice;
  assert.equal(full.verdict, "GEBLOKKEERD", "with three REGIE positions the veto applies again");
});

test("REGIE logs a data-trust block before the advice reaches the portfolio", () => {
  const agents = makeAgents();
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const trust = { status: "block", summary: "SOL/EUR heeft geen geldige verse bied- en laatprijs.", issues: [] };
  const { advice, log, changed } = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: pendingPortfolio, now: NOW, dataTrust: trust });
  assert.equal(changed, true);
  assert.equal(advice.verdict, "GEBLOKKEERD");
  assert.equal(advice.buyAdvices.find((row) => row.symbol === "SOL").blocker.code, "data-trust");
  assert.equal(log.points.at(-1).verdict, "GEBLOKKEERD");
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

test("every advice row explains the main blocker, the next step and the paperbot difference", () => {
  const agents = makeAgents();
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const withPending = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: pendingPortfolio, now: NOW }).advice;
  const buy = withPending.buyAdvices[0];
  assert.equal(buy.advice, "KOOP");
  assert.equal(buy.blocker, null);
  assert.equal(buy.needs, "Eerst nodig: de koers moet de koopzone van de paperbot raken; dan volgt een fictieve koop.");
  assert.equal(buy.paperbot.label, "Koopzone actief");
  assert.equal(buy.paperbot.differs, false);
  assert.equal(buy.paperbot.basis, "paperregister");
  assert.match(buy.paperbot.text, /heeft de koopzone al klaar/);
  assert.equal(withPending.blocker, null);
  assert.equal(withPending.needs, buy.needs);
  assert.deepEqual(withPending.disagreements, []);

  const noPending = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: { position: null, pending: null }, now: NOW }).advice;
  const buyNoPending = noPending.buyAdvices[0];
  assert.equal(buyNoPending.advice, "KOOP");
  assert.equal(buyNoPending.needs, "Eerst nodig: de paperbot publiceert een koopzone en de koers moet die zone raken.");
  assert.equal(buyNoPending.paperbot.label, "Geen koopzone");
  assert.equal(buyNoPending.paperbot.differs, true);
  assert.match(buyNoPending.paperbot.reason, /nog geen koopzone vrijgegeven/);
  assert.equal(noPending.blocker, null);
  assert.deepEqual(noPending.disagreements, [{ symbol: "SOL", side: "buy", advice: "KOOP", paperbot: "Geen koopzone", text: buyNoPending.paperbot.reason }]);
});

test("a veto or a bot objection becomes the primary blocker with a concrete fix", () => {
  const vetoAgents = makeAgents({ risk: { status: "VETO", verdict: "VETO", tone: "warning", headline: "Nieuwe instap geblokkeerd: minuutplanner nog niet klaar.", nextSteps: ["Controleer de minuutplanner."] } });
  const vetoConsensus = buildConsensus(vetoAgents, { selected: "SOL" });
  const veto = buildAdvice({ agents: vetoAgents, consensus: vetoConsensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: pendingPortfolio, now: NOW }).advice;
  const vetoRow = veto.buyAdvices[0];
  assert.equal(vetoRow.advice, "GEBLOKKEERD");
  assert.deepEqual(vetoRow.blocker, { code: "risk-veto", label: "RISK blokkeert", detail: "Nieuwe instap geblokkeerd: minuutplanner nog niet klaar.", fix: "Controleer de minuutplanner." });
  assert.equal(vetoRow.needs, "Eerst nodig: controleer de minuutplanner.");
  assert.equal(veto.blocker.code, "risk-veto");
  assert.equal(veto.needs, vetoRow.needs);
  assert.equal(vetoRow.paperbot.label, "Koopzone actief");
  assert.equal(vetoRow.paperbot.differs, true, "REGIE blokkeert while the paperbot still has a pending zone");
  assert.match(vetoRow.paperbot.reason, /actieve koopzone in SOL\/EUR/);
  assert.equal(veto.disagreements.length, 1);
  assert.equal(veto.disagreements[0].advice, "GEBLOKKEERD");

  const rugAgents = makeAgents({ rug: { verdict: "LET_OP", status: "WARNING", tone: "warning", headline: "Spread te wijd en orderboek dun." } });
  const rugConsensus = buildConsensus(rugAgents, { selected: "SOL" });
  const rug = buildAdvice({ agents: rugAgents, consensus: rugConsensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: { position: null, pending: null }, now: NOW }).advice;
  const rugRow = rug.buyAdvices[0];
  assert.notEqual(rugRow.advice, "KOOP");
  assert.equal(rugRow.blocker.code, "rug-block");
  assert.equal(rugRow.blocker.label, "RUG waarschuwt");
  assert.equal(rugRow.blocker.detail, "Spread te wijd en orderboek dun.");
  assert.match(rugRow.blocker.fix, /spread onder 0,3%/);
  assert.match(rugRow.needs, /^Eerst nodig: kies een markt/);
  assert.equal(rug.blocker.label, "RUG waarschuwt");

  const signalAgents = makeAgents({ signal: { verdict: "KETEN_GEBROKEN", status: "ALERT", tone: "negative", headline: "De hash-keten van het signaal logboek is gebroken." } });
  const signalConsensus = buildConsensus(signalAgents, { selected: "SOL" });
  const broken = buildAdvice({ agents: signalAgents, consensus: signalConsensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: { position: null, pending: null }, now: NOW }).advice;
  assert.equal(broken.blocker.code, "signaal-keten");
  assert.equal(broken.buyAdvices[0].blocker.label, "Signaalketen gebroken");
  assert.match(broken.buyAdvices[0].blocker.fix, /signalenlogboek/);
});

test("an open position blocks a second buy and the sell advice explains the exit rule", () => {
  const agents = makeAgents();
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const position = { symbol: "SOL", entry: 54, stop: 53.51, target: 56.7, mark: 54.2, openPnl: 0.2, openPnlPct: 0.37 };
  const sell = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: { position, pending: null }, now: NOW }).advice;
  const buy = sell.buyAdvices[0];
  assert.equal(buy.advice, "WACHT");
  assert.equal(buy.blocker.code, "open-positie");
  assert.equal(buy.blocker.label, "Al open positie");
  assert.match(buy.blocker.fix, /EXIT de positie sluit/);
  assert.equal(buy.needs, "Eerst nodig: EXIT moet de open positie sluiten voordat een nieuwe instap mogelijk is.");
  assert.equal(buy.paperbot.label, "Open positie");
  assert.equal(buy.paperbot.differs, false);
  const sellRow = sell.sellAdvices[0];
  assert.equal(sellRow.advice, "AANHOUDEN");
  assert.equal(sellRow.blocker, null);
  assert.match(sellRow.needs, /^Eerst nodig: EXIT blijft stop, doel en 72 uur bewaken/);
  assert.equal(sellRow.paperbot.differs, false);
  assert.match(sellRow.paperbot.text, /houdt de positie aan/);
  assert.equal(sell.blocker.code, "open-positie", "the overarching advice has no buy or sell action");
  assert.deepEqual(sell.disagreements, []);

  const stopSell = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: { position: { ...position, mark: 53.4, openPnl: -0.6 }, pending: null }, now: NOW }).advice;
  assert.equal(stopSell.verdict, "VERKOOP");
  assert.equal(stopSell.blocker, null, "a sell advice is not blocked by the open position");
  assert.match(stopSell.needs, /^Eerst nodig: de paperbot sluit de positie via de vaste uitstapregel/);
  assert.equal(stopSell.sellAdvices[0].blocker, null);
  assert.equal(stopSell.sellAdvices[0].paperbot.differs, false);
  assert.match(stopSell.sellAdvices[0].paperbot.text, /sluit de positie via de vaste uitstapregel/);
  assert.deepEqual(stopSell.disagreements, []);

  const noMark = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: { position: { ...position, mark: null }, pending: null }, now: NOW }).advice;
  assert.equal(noMark.sellAdvices[0].advice, "WACHT");
  assert.equal(noMark.sellAdvices[0].blocker.code, "geen-verse-koers");
  assert.match(noMark.sellAdvices[0].needs, /^Eerst nodig: wacht op een verse bied- en laatprijs/);
});

test("a SCOUT candidate outside the focus market gets its own blocker and stays outside the paperbot", () => {
  const agents = makeAgents();
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const withCandidate = { items: [scoutResearch.items[0], { rank: 2, symbol: "ETH", market: markets[1], complete: true, checks: { orderboek: true, "1u": true },
    technical: { hour: { available: true, trend: true, aboveEma20: true }, aligned: true }, orderBook: { imbalancePct: 20 }, flow: { netFlow: 900 } }] };
  const { advice } = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: pendingPortfolio, scoutResearch: withCandidate, now: NOW });
  const eth = advice.buyAdvices.find((row) => row.symbol === "ETH");
  assert.equal(eth.advice, "KOOPKANDIDAAT");
  assert.equal(eth.blocker.code, "tiende-botcontrole");
  assert.match(eth.blocker.fix, /Kies deze markt/);
  assert.match(eth.needs, /kies ETH\/EUR/);
  assert.equal(eth.paperbot.label, "Buiten gekozen markt");
  assert.equal(eth.paperbot.differs, false);
  assert.match(eth.paperbot.text, /handelt alleen op de gekozen markt SOL\/EUR/);
  assert.equal(advice.disagreements.some((row) => row.symbol === "ETH"), false);

  const incomplete = { items: [{ rank: 1, symbol: "ETH", market: markets[1], complete: false, checks: { orderboek: false, "1u": true },
    technical: { hour: { available: true, trend: false, aboveEma20: false }, aligned: false }, orderBook: { imbalancePct: 0 }, flow: { netFlow: 0 } }] };
  const second = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio: { position: null, pending: null }, scoutResearch: incomplete, now: NOW }).advice;
  const ethIncomplete = second.buyAdvices.find((row) => row.symbol === "ETH");
  assert.equal(ethIncomplete.advice, "VOLGEN");
  assert.equal(ethIncomplete.blocker.code, "onderzoek-onvolledig");
  assert.match(ethIncomplete.blocker.detail, /Ontbreekt nog: orderboek/);
  assert.equal(ethIncomplete.paperbot.label, "Buiten gekozen markt");
});

test("REGIE sees a koopadvies on another market than the paperbot's open position or pending zone", () => {
  const agents = makeAgents({ scout: { verdict: "GEEN_KANS", status: "SCANNING", headline: "Geen kans", symbol: null } });
  const consensus = buildConsensus(agents, { selected: "SOL" });
  assert.equal(consensus.verdict, "CONFIRMED");
  const otherPosition = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: { position: { symbol: "ETH", entry: 1350, stop: 1336, target: 1417, mark: 1380 }, pending: null }, now: NOW }).advice;
  const buy = otherPosition.buyAdvices[0];
  assert.equal(buy.advice, "KOOP");
  assert.equal(buy.paperbot.label, "Open positie");
  assert.equal(buy.paperbot.differs, true);
  assert.match(buy.paperbot.reason, /open positie in ETH\/EUR/);
  assert.equal(otherPosition.disagreements[0].symbol, "SOL");
  assert.equal(otherPosition.disagreements[0].paperbot, "Open positie");

  const otherPending = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: { position: null, pending: { symbol: "ETH", entry: 1370, entryLow: 1365, stop: 1357, target: 1438, expiresAt: NOW + 600000 } }, now: NOW }).advice;
  const pendingBuy = otherPending.buyAdvices[0];
  assert.equal(pendingBuy.advice, "KOOP");
  assert.equal(pendingBuy.paperbot.differs, true);
  assert.match(pendingBuy.paperbot.reason, /wacht al op een koopzone in ETH\/EUR/);
  assert.equal(otherPending.disagreements.length, 1);
});
