import test from "node:test";
import assert from "node:assert/strict";
import { buildCollaboration } from "../lib/bot-collaboration.js";
import { buildAdvice } from "../lib/bot-advice.js";
import { buildConsensus } from "../lib/consensus.js";
import { buildPriceTriggers } from "../lib/price-triggers.js";
import { summarizeRegiePortfolio } from "../lib/regie-portfolio.js";

const elements = new Map();
const ids = ["#bots-overview", "#teams-overview", "#advice-overview", "#next-action-center", "#next-desk-next", "#advice-next",
  "#paper-forensics", "#advice-calibration", "#blocker-outcomes", "#advice-disagreements", "#experimental-trials", "#ops-health", "#desk-shadow"];
for (const id of ids) elements.set(id, { innerHTML: "" });
globalThis.document = {
  querySelector: (selector) => elements.get(selector) || null,
  addEventListener: () => {}
};
const { renderBotViews } = await import("../public/bots-ui.js");
const { renderNextUi } = await import("../public/next-ui.js");
const { renderInsights } = await import("../public/insights-ui.js");
const { renderShadowPortfolios } = await import("../public/shadow-ui.js");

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
for (const agent of agents) agent.health = { status: "ok", label: "Gezond", issues: [] };
const markets = [{ symbol: "SOL", bid: 54, ask: 54.02, mid: 54.01, price: 54.01, change24h: 3.5, spreadPct: 0.03, volumeQuote: 8_000_000 }];
const portfolio = { position: null, pending: { symbol: "SOL", entryLow: 53.8, entry: 54, stop: 53.51, target: 56.7, expiresAt: NOW + 600000 } };

function assertMobileTables(html, label) {
  const tables = [...html.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/g)].map((match) => match[0]);
  assert.ok(tables.length > 0, `${label}: er is geen tabel gerenderd`);
  for (const table of tables) {
    const open = table.slice(0, table.indexOf(">") + 1);
    assert.match(open, /bv-mobile-cards/, `${label}: tabel mist bv-mobile-cards: ${open}`);
    for (const cell of table.matchAll(/<td\b[^>]*>/g)) {
      assert.match(cell[0], /data-label="[^"]+"/, `${label}: td mist data-label: ${cell[0]}`);
    }
  }
  return tables.length;
}

test("elke tabel in de advies-, bot- en samenwerkingsweergave is een mobiele kaart met labels", () => {
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const journal = { entries: [{ at: NOW - 1000, agentId: "scout", verdict: "KANS", text: "Kans gezien" }] };
  const collaboration = buildCollaboration({ agents, consensus, journal, now: NOW });
  const built = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio, collaboration, now: NOW });
  const scoreboard = {
    horizons: [{ key: "15m", label: "15 min" }, { key: "1h", label: "1 uur" }],
    advice: [{ key: "KOOP", horizons: { "15m": { n: 2, meanPct: 1.5, hitRate: 100, good: 2, decided: 2 } } }],
    teams: [{ name: "Marktfilter", horizons: { "1h": { n: 1, meanPct: -2, hitRate: 0, good: 0, decided: 1 } } }],
    recent: [{ group: "advice", key: "KOOP", symbol: "SOL", direction: "up", at: NOW, returns: { "15m": 1.5, "1h": 0.5 } }],
    pending: 0,
    levels: { advice: [{ key: "KOOP", n: 2, target: 1, invalidated: 1, unresolved: 0, targetRatePct: 50, avgTargetNetPct: 1, avgInvalidatedNetPct: -0.5 }], note: "Let op." }
  };
  const regiePortfolio = summarizeRegiePortfolio(null, {
    quotes: new Map([["SOL", { bid: 54, ask: 54.02, stale: false }]]),
    paperPortfolio: { equity: 50, netPnl: 0, roiPct: 0, closedTrades: 0 }, now: NOW
  });
  const data = { agents, consensus, collaboration, advice: built.advice, scoreboard, log: journal.entries,
    priceTriggers: buildPriceTriggers({ advice: built.advice, markets, portfolio, now: NOW }), regiePortfolio };
  renderBotViews(data);
  const teams = elements.get("#teams-overview").innerHTML;
  const advice = elements.get("#advice-overview").innerHTML;
  assertMobileTables(teams, "samenwerking");
  assert.match(teams, /class="bv-network bv-network-wide"/);
  assert.match(teams, /class="bv-network-compact" viewBox="0 0 340 /);
  assert.match(teams, /class="bv-network-hub"/);
  const bots = elements.get("#bots-overview").innerHTML;
  assert.equal((bots.match(/class="bv-more"/g) || []).length, 10, "elke botkaart heeft een inklapbaar deel");
  assert.match(bots, /Meer over CHIEF/);
  assert.match(advice, /Meer over SOL\/EUR/);
  assertMobileTables(advice, "advies");
  assert.match(advice, /class="bv-jumpnav"/);
  assert.match(advice, /id="advice-scoreboard"/);
  assert.match(advice, /id="advice-regie-portfolio"/);
  assert.match(advice, /id="advice-trade-cards"/);
  assert.match(advice, /id="advice-inputs"/);
  assert.match(advice, /id="regie-account-summary"/);
  assert.match(advice, /Wat betekent/);
  assert.match(advice, /REGIE heeft 3 van 3 posities vrij/);
});

test("elke tabel in de dashboardkaarten en de extra advieskaarten is een mobiele kaart met labels", () => {
  const data = {
    actionCenter: { counts: {}, items: [], summary: "" },
    executionPolicy: { items: [{ startedAt: NOW, symbol: "SOL", policy: "market", outcome: "ok", estimatedSavingEur: 0.1, savingPct: 0.2 }], stats: {}, note: "" },
    portfolioRisk: {
      positions: [{ source: "paperbot", symbol: "SOL", group: "Layer 1", allocationEur: 5, stop: 50, stopLossEur: 0.2, riskPctOfEquity: 0.4, openPnlEur: 0.1 }],
      riskBudget: {}, exposureByGroup: [], positionCount: 1, totalExposureEur: 5, totalStopLossEur: 0.2, summary: "", note: ""
    },
    trialPromotion: { counts: {}, items: [{ name: "Proef", kind: "teamlid", verdict: "meer_meten", tradesCount: 3, drawdownPct: 1, stressNetPnl: -0.2, action: "Blijf meten", reasons: ["reden"] }], summary: "", rule: "", note: "" },
    paperValidation: {
      stats: {}, items: [{ symbol: "SOL", at: NOW, status: "closed", outcome: "right", allocation: 5, stop: 50, target: 60, checks: [{ ok: true }], net: 0.3, netPct: 1, reason: "doel", lesson: "les" }],
      checks: {}, lessons: [], summary: "", note: ""
    },
    liveRehearsal: { checks: [], trades: [{ symbol: "SOL", status: "ok", paperNet: 0.2, liveNet: 0.19, diffEur: -0.01, slippagePct: 0.1, stressNet: 0.1 }], totals: {}, limits: {}, verdict: "ok", summary: "", note: "" },
    botValue: { counts: {}, items: [{ id: "scout", label: "SCOUT", role: "verkenner", verdict: "waardevol", tone: "positive", metrics: { checks: 10, hitRatePct: 55, avgNetPct: 1.2 }, valueScore: 60, current: { present: true, status: "ok", verdict: "kans" }, detail: "" }], summary: "", note: "" },
    entryGuard: {
      exposure: { candidateGroupPct: 10, candidateSymbolPct: 5, groups: [{ label: "Layer 1", value: 5, pct: 10, valueAfter: 6, pctAfter: 12, symbols: ["SOL"] }] },
      blockers: [], warnings: [], limit: {}, allowed: true, summary: "", rule: ""
    },
    coinTime: { counts: {}, symbols: [{ symbol: "SOL", price: 54, changePct: { m30: 0.1, h1: 0.2, h2: 0.3, h4: 0.4, h24: 1 }, trend: "stijgend", volatilityPct: 2, volumeQuote: 1_000_000, flags: [] }], note: "" },
    adviceStability: { counts: {}, items: [{ symbol: "SOL", verdict: "KOOP", side: "buy", changes24h: 1, label: "stabiel", tone: "positive", stabilityPct: 80, lastChangeAt: NOW }], changes: [], note: "" },
    adviceRegime: { currentRows: [{ label: "RISK_ON", n: 12, hitRatePct: 55, lowPct: 40, highPct: 70, avgNetPct: 1 }], otherRows: [], currentAdvice: {}, note: "" }
  };
  renderNextUi(data);
  const dashboard = elements.get("#next-desk-next").innerHTML;
  const adviceNext = elements.get("#advice-next").innerHTML;
  const dashboardTables = assertMobileTables(dashboard, "dashboardkaarten");
  const adviceTables = assertMobileTables(adviceNext, "extra advieskaarten");
  assert.ok(dashboardTables >= 7, `verwacht minstens 7 dashboardtabellen, kreeg ${dashboardTables}`);
  assert.ok(adviceTables >= 3, `verwacht minstens 3 extra adviestabellen, kreeg ${adviceTables}`);
});

test("de dashboardtabellen in inzichten en proefportefeuilles zijn mobiele kaarten met labels", () => {
  renderInsights({
    forensics: { closedTrades: 1, recent: [{ symbol: "SOL", at: NOW, reason: "doel", mfePct: 1, maePct: -0.5, exitQualityPct: 80, exitQuality: "goed", net: 0.3 }], note: "" },
    scoreboard: {
      horizons: [{ key: "1h", label: "1 uur" }, { key: "4h", label: "4 uur" }],
      calibration: [{ label: "hoog", horizons: { "1h": { n: 2, meanNetPct: 1, hitRate: 50 } } }],
      net: { advice: [{ key: "KOOP", horizons: { "1h": { n: 2, meanPct: 1, meanNetPct: 0.5 } } }] },
      levels: { advice: [{ key: "KOOP", n: 2, target: 1, invalidated: 1, unresolved: 0, targetRatePct: 50, avgTargetNetPct: 1, avgInvalidatedNetPct: -0.5 }], note: "" }
    },
    blockerOutcomes: {
      horizons: [{ key: "1h", label: "1 uur" }, { key: "24h", label: "24 uur" }],
      items: [{ label: "RISK", horizons: {
        "1h": { n: 2, meanNetPct: 0.1, avoided: 1, missed: 0 },
        "24h": { n: 2, meanNetPct: 0.1, avoided: 1, missed: 0, path: { n: 2, targetFirst: 1, stopFirst: 1, bothFirst: 0, noHit: 0, targetFirstPct: 50, stopFirstPct: 50, avgMaxRisePct: 1, avgMaxDropPct: -0.5 } }
      }, verdict: "neutraal", meanNetPct: 0.1 }], note: ""
    },
    disagreements: null,
    opsHealth: null
  });
  assertMobileTables(elements.get("#paper-forensics").innerHTML, "forensiek");
  assertMobileTables(elements.get("#advice-calibration").innerHTML, "ijking");
  assertMobileTables(elements.get("#blocker-outcomes").innerHTML, "blokkades");

  const item = {
    id: "control", name: "Controle", netPnl: 0.2, rule: "regel", equity: 50, roiPct: 0.4, drawdownPct: 1, tradesCount: 1,
    evaluation: { verdict: "onbeslist", status: "te weinig trades", n: 1, minTrades: 30 }, trades: [], execution: { trades: 0 }, regimes: {}
  };
  renderShadowPortfolios({
    selected: "SOL",
    shadowPortfolios: {
      items: [item],
      benchmark: { ...item, id: "cash", name: "Contant", netPnl: 0, evaluation: { status: "nulmeting" } },
      evaluationRule: ""
    }
  });
  assertMobileTables(elements.get("#desk-shadow").innerHTML, "proefportefeuilles");
});

test("het REGIE-blok toont bij een volle portefeuille welk verkoopadvies telt en zet het overgeslagen advies bovenaan", () => {
  const consensus = buildConsensus(agents, { selected: "SOL" });
  const collaboration = buildCollaboration({ agents, consensus, journal: { entries: [] }, now: NOW });
  const built = buildAdvice({ agents, consensus, markets, selectedMarket: markets[0], selected: "SOL", portfolio, collaboration, now: NOW, regiePositions: 3 });
  const advice = { ...built.advice, sellAdvices: [{ symbol: "BTC", advice: "VERKOOP" }] };
  const base = summarizeRegiePortfolio(null, { quotes: new Map(), paperPortfolio: { equity: 50, netPnl: 0, roiPct: 0, closedTrades: 0 }, now: NOW });
  const regiePortfolio = {
    ...base,
    positions: [{ symbol: "BTC" }, { symbol: "ETH" }, { symbol: "SOL" }],
    lastSkip: { symbol: "UNI", reason: "te_weinig_cash", at: NOW }
  };
  renderBotViews({ agents, consensus, collaboration, advice, regiePortfolio, scoreboard: null, priceTriggers: [] });
  const html = elements.get("#advice-overview").innerHTML;
  assert.match(html, /REGIE is vol \(3\/3\)/);
  assert.match(html, /verkoopt BTC\/EUR bij het huidige VERKOOP-advies/);
  assert.match(html, /Laatste overgeslagen KOOP-advies: UNI\/EUR · te weinig cash/);
  assert.ok(html.indexOf('id="regie-position-room"') < html.indexOf('id="advice-regie-portfolio"'), "het overgeslagen advies staat in het positieruimtepaneel");
  assert.ok(!/id="advice-regie-portfolio"[\s\S]*Laatste overgeslagen KOOP-advies/.test(html), "geen dubbele melding onderaan");
});
