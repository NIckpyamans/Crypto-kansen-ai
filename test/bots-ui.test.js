import test from "node:test";
import assert from "node:assert/strict";
import { buildCollaboration } from "../lib/bot-collaboration.js";
import { buildAdvice } from "../lib/bot-advice.js";
import { buildConsensus } from "../lib/consensus.js";
import { summarizeScoreboard } from "../lib/advice-scoreboard.js";
import { buildPriceTriggers } from "../lib/price-triggers.js";
import { summarizeRegiePortfolio } from "../lib/regie-portfolio.js";

const elements = new Map([["#bots-overview", { innerHTML: "" }], ["#teams-overview", { innerHTML: "" }], ["#advice-overview", { innerHTML: "" }]]);
globalThis.document = { querySelector: (selector) => elements.get(selector) || null };
const { renderBotViews } = await import("../public/bots-ui.js");

const NOW = Date.parse("2026-12-21T12:00:00Z");
const IDS = ["chief", "scout", "rug", "whale", "sniper", "risk", "exit", "shill", "signal", "journal"];
const BASE = {
  chief: { status: "BRIEFING", verdict: "RISK_ON", tone: "positive", headline: "Risk-on: BTC +2,0%", symbol: "SOL" },
  scout: { status: "SCANNING", verdict: "KANS", tone: "positive", headline: "Kans gezien: SOL/EUR +3,5%", symbol: "SOL" },
  rug: { status: "CHECKING", verdict: "SCHOON", tone: "positive", headline: "Schoon: SOL/EUR", symbol: "SOL" },
  whale: { status: "READING", verdict: "BID_HEAVY", tone: "positive", headline: "Kopers zwaarder", symbol: "SOL" },
  sniper: { status: "READY", verdict: "SETUP_KLAAR", tone: "positive", headline: "Setup bevestigd in SOL/EUR", symbol: "SOL" },
  risk: { status: "OK", verdict: "BINNEN_GRENS", tone: "positive", headline: "Binnen grenzen", symbol: "SOL", nextSteps: ["Volg de paperbot."] },
  exit: { status: "IDLE", verdict: "GEEN_POSITIE", tone: "neutral", headline: "Geen open positie", symbol: "SOL" },
  shill: { status: "CALM", verdict: "GEEN_HYPE", tone: "positive", headline: "Geen hype", symbol: "SOL" },
  signal: { status: "IDLE", verdict: "WEBHOOK_UIT", tone: "neutral", headline: "Webhook staat uit", symbol: "SOL" },
  journal: { status: "RECORDING", verdict: "VASTGELEGD", tone: "neutral", headline: "Journaal actief", symbol: "SOL" }
};
const agents = IDS.map((id) => ({
  id, name: id.toUpperCase(), color: "#60a5fa", role: `${id}-rol`, character: "karakter", summary: "samenvatting",
  findings: [{ key: "k", label: "Label", value: "Waarde", tone: "neutral" }], ...BASE[id]
}));
const markets = [{ symbol: "SOL", bid: 54, ask: 54.02, mid: 54.01, price: 54.01, change24h: 3.5, spreadPct: 0.03, volumeQuote: 8_000_000 }];
const portfolio = { position: null, pending: { symbol: "SOL", entryLow: 53.8, entry: 54, stop: 53.51, target: 56.7, expiresAt: NOW + 600000 } };

test("the bots, collaboration and advice tabs render from the desk data without errors", () => {
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const journal = { entries: [{ at: NOW - 1000, agentId: "scout", verdict: "KANS", text: "Kans gezien" }] };
  const collaboration = buildCollaboration({ agents, consensus, journal, now: NOW });
  const first = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio, collaboration, now: NOW });
  const second = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio, collaboration,
    previous: { ...first.log, last: { key: first.log.last.key, at: NOW - 20 * 60000 } }, now: NOW });
  const scoreboard = summarizeScoreboard({
    version: 1, updatedAt: NOW, pending: [], last: {},
    stats: { advice: { KOOP: { "15m": { n: 2, sumReturnPct: 3, good: 2, bad: 0 } } }, team: { markt: { "24h": { n: 1, sumReturnPct: -2, good: 0, bad: 1 } } } },
    recent: [{ group: "advice", key: "KOOP", symbol: "SOL", direction: "up", at: NOW, returns: { "15m": 1.5, "1h": 0.5, "4h": -1, "24h": 2 } }]
  });
  const data = { agents, consensus, collaboration, advice: second.advice, scoreboard, log: journal.entries,
    priceTriggers: buildPriceTriggers({ advice: second.advice, markets, portfolio, now: NOW }),
    regiePortfolio: summarizeRegiePortfolio(null, { quotes: new Map([["SOL", { bid: 54, ask: 54.02, stale: false }]]),
      paperPortfolio: { equity: 50, netPnl: 0, roiPct: 0, closedTrades: 0 }, now: NOW }) };
  for (const agent of data.agents) agent.health = { status: "ok", label: "Gezond", issues: [] };
  renderBotViews(data);
  const bots = elements.get("#bots-overview").innerHTML;
  const teams = elements.get("#teams-overview").innerHTML;
  const advice = elements.get("#advice-overview").innerHTML;
  assert.match(bots, /Wat de tien bots nu doen/);
  assert.match(bots, /Journaal: <b>1<\/b>/);
  assert.match(bots, /Stemming van de tien bots/);
  assert.match(bots, /Activiteit per bot/);
  for (const id of IDS) assert.match(bots, new RegExp(`>${id.toUpperCase()}<`));
  assert.match(teams, /Welke bots werken samen en welke blijven los\?/);
  assert.match(teams, /ORKEST/);
  assert.match(teams, /Marktfilter/);
  assert.match(teams, /Kans en instap/);
  assert.match(teams, /Risico en uitstap/);
  assert.match(teams, /Overeenstemming nu/);
  assert.match(teams, /Onderzoeksuitkomst per bot/);
  assert.match(teams, /Samenwerkingsnetwerk van ORKEST/);
  assert.match(teams, /Wat heb je aan deze samenwerking\?/);
  assert.match(teams, /<details class="bv-background">/);
  assert.match(teams, /Eens nu/);
  assert.match(advice, /Koop- en verkoopadvies uit alle bots/);
  assert.match(advice, /REGIE/);
  assert.match(advice, /Koopadviezen/);
  assert.match(advice, /Verkoopadviezen/);
  assert.match(advice, /Invoer van de tien bots/);
  assert.match(advice, /Advieskracht in de tijd/);
  assert.match(advice, /Geen open positie/);
  assert.match(advice, /Gewogen staat van dienst en eigen positieruimte/);
  assert.match(advice, /Nog geen bewezen staat van dienst; alle stemmen wegen gelijk/);
  assert.match(advice, /0\/3/);
  assert.match(advice, /3 posities vrij/);
  assert.match(advice, /Geen open REGIE-posities; wacht op een KOOP-advies\./);
  assert.match(advice, /Scorebord · koers na het advies/);
  assert.match(advice, /Adviezen van REGIE/);
  assert.match(advice, /Teams van ORKEST/);
  assert.match(advice, /15 min<\/th><th>1 uur<\/th><th>4 uur<\/th><th>24 uur<\/th>/);
  assert.match(advice, /KOOP[\s\S]*gem\. · 2× · 2\/2 goed/);
  assert.match(advice, /Marktfilter[\s\S]*−2,0%|Marktfilter[\s\S]*-2,0%/);
  assert.match(advice, /Laatste adviezen met uitslag/);
  assert.match(advice, /15 min \+1,5%/);
  assert.match(bots, /Advies-scorebord · REGIE en ORKEST/);
  assert.match(bots, /Gezond/);
  assert.match(advice, /REGIE-proefportefeuille · koopt, houdt aan en verkoopt/);
  assert.match(advice, /Open posities/);
  assert.match(advice, /Paperbot<\/b>/);
  assert.match(advice, /Papieren voorwaardelijke order/);
  assert.match(advice, /Gezondheid/);
  assert.match(advice, /<th>Gezondheid<\/th>/);
});

test("the REGIE tab shows the weighted track record and its own three-position room", () => {
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const weighted = {
    horizon: "4h", verdict: "STEUN", title: "Gewogen oordeel: steun overheerst",
    summary: "1 van 2 stemmende bots heeft een bewezen staat van dienst op 4 uur.",
    provenCount: 1, speakerCount: 2, counts: { support: 2.45, block: 0, caution: 0, wait: 1 },
    rows: [
      { agentId: "chief", name: "CHIEF", stance: "support", weight: 1.45, proven: true, n: 34, lower: 58.2 },
      { agentId: "risk", name: "RISK", stance: "wait", weight: 1, proven: false, n: 0, lower: null }
    ],
    fairness: { note: "Ondergrens 95% (Wilson), minimaal 20 gevallen." }, note: "Alleen observatie."
  };
  const paperPosition = { symbol: "SOL", entry: 53, stop: 52.5, target: 56, mark: 54, openPnl: 0.2, openPnlPct: 1 };
  const built = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL",
    portfolio: { position: paperPosition, pending: null }, now: NOW, weightedConsensus: weighted, regiePositions: 2 });
  const regiePortfolio = { ...summarizeRegiePortfolio(null, { quotes: new Map(), paperPortfolio: { equity: 50, netPnl: 0, roiPct: 0, closedTrades: 0 }, now: NOW }),
    positions: [{ symbol: "BTC" }, { symbol: "ETH" }] };
  const data = { agents, consensus, advice: built.advice, weightedConsensus: weighted, regiePortfolio, scoreboard: null, priceTriggers: [] };
  renderBotViews(data);
  const advice = elements.get("#advice-overview").innerHTML;
  assert.match(advice, /Gewogen staat van dienst en eigen positieruimte/);
  assert.match(advice, /1 bewezen van 2 stemmende bots/);
  assert.match(advice, /CHIEF[\s\S]*1\.45× bewezen[\s\S]*34 gevallen[\s\S]*95%-ondergrens 58,2%/);
  assert.match(advice, /REGIE-score: \+\d+ punten door de bewezen staat van dienst/);
  assert.match(advice, /Ondergrens 95% \(Wilson\), minimaal 20 gevallen\./);
  assert.match(advice, /2\/3[\s\S]*1 positie vrij/);
  assert.match(advice, /Open in REGIE: BTC\/EUR, ETH\/EUR\./);
  assert.match(advice, /naast de ene positie van de paperbot/);
});
