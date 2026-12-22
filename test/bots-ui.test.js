import test from "node:test";
import assert from "node:assert/strict";
import { buildCollaboration } from "../lib/bot-collaboration.js";
import { buildAdvice } from "../lib/bot-advice.js";
import { buildConsensus } from "../lib/consensus.js";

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
  const data = { agents, consensus, collaboration, advice: second.advice, log: journal.entries };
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
  assert.match(advice, /Koop- en verkoopadvies uit alle bots/);
  assert.match(advice, /REGIE/);
  assert.match(advice, /Koopadviezen/);
  assert.match(advice, /Verkoopadviezen/);
  assert.match(advice, /Invoer van de tien bots/);
  assert.match(advice, /Advieskracht in de tijd/);
  assert.match(advice, /Geen open positie/);
});
