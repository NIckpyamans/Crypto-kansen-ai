import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupStudySummary, updateSetupStudy, hasOpenSetupRows, HORIZON_GRACE_MS, PATTERN_VERSION,
  ROLLUP_VERSION, MIN_PATTERN_COINS, MIN_PATTERN_DAYS } from "../lib/setup-study.js";
import { refreshSetupStudy } from "../lib/research.js";
import { MIN_PATTERN_SAMPLES, MIN_EDGE_PCT, attachEvidence, metricFor, summarizeShadow,
  addPatternReviewDecision, normalizePatternReviewDecisions, evidenceCardForItem, costSensitivityFor } from "../lib/pattern-evidence.js";
import { buildCoinDossiers, summarizeCoinDossiers, buildDossierBriefs, buildBotEvidencePackets } from "../lib/coin-dossiers.js";
import { updateTrackRecord, summarizeTrackRecord } from "../lib/track-record.js";
import { evaluateAgents, updateJournal } from "../lib/agents.js";
import { cronAlertItems, URGENT_KINDS } from "../lib/alert-delivery.js";
import { priorityFor } from "../lib/alert-preferences.js";
import { buildDeskExtras } from "../lib/desk-extras.js";

globalThis.document = { querySelector: () => null, addEventListener: () => {} };
const { opportunityHtml } = await import("../public/next-ui.js");
const { patternStudyHtml, decisionGateHtml } = await import("../public/insights-ui.js");

const HOUR = 3600000, DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-01T00:00:00Z");
let seq = 0;
const makeRow = (overrides = {}) => {
  const at = overrides.at ?? T0;
  return {
    id: `row-${++seq}`, symbol: "AAA", at, closedAt: at, ask: 100,
    setups: [], patterns: [], primaryFrame: "5m",
    frames: [{ frame: "5m", setups: overrides.setups || [], patterns: overrides.patterns || [] }],
    confluence: [], bearish: false, emaBreak: false, regime: "risk-on", fallback: null,
    h1: 0, h4: 0, h24: 0, h72: 0, misses: 0, path: null, ...overrides
  };
};
const makeStudy = (archive, { updatedAt = T0 + 5 * HOUR, shadow = [] } = {}) => ({
  version: 2, since: T0 - DAY, updatedAt, observations: [], pending: [], archive, shadow
});
const evidenceStudy = ({ hammerCount = 60, baseCount = 60 } = {}) => {
  // Minstens 6 munten, 5 dagen en 30 bevestigingsmetingen na de eerste 30.
  const hammer = Array.from({ length: hammerCount }, (_, i) => makeRow({ symbol: `H${i % 8}`, at: T0 + i * 4 * HOUR,
    patterns: ["hammer"], h4: 1 }));
  const base = Array.from({ length: baseCount }, (_, i) => makeRow({ symbol: `B${i % 8}`, at: T0 + i * 4 * HOUR, h4: 0 }));
  return makeStudy([...hammer, ...base], { updatedAt: T0 + 12 * DAY });
};

test("patroonbewijs telt pas vanaf 30 metingen en 60% dekking, met 95%-band en basislijn", () => {
  const summary = setupStudySummary(evidenceStudy());
  const entry = summary.evidence["pattern:hammer:5m"];
  assert.ok(entry);
  assert.equal(entry.samples, 60);
  assert.equal(entry.coins, 8);
  assert.ok(entry.days >= 5);
  assert.equal(entry.confirmed, true);
  assert.equal(entry.confirmation.samples, 30);
  assert.equal(entry.coveragePct, 100);
  assert.equal(entry.status, "promising");
  assert.equal(entry.net4hPct, 1);
  assert.equal(entry.horizons[4].baselinePct, 0.5);
  assert.equal(entry.edgePct, 0.5);
  assert.ok(entry.horizons[4].lowPct > 0);
  assert.ok(entry.horizons[4].highPct >= entry.horizons[4].lowPct);
  assert.equal(entry.pace.samplesPerDay > 0, true);
  assert.equal(summary.pace.samplesPerDay > 0, true);
  assert.equal(summary.review.readyCount >= 1, true);
  assert.ok(summary.review.readyGroups.some((row) => row.id === "pattern:hammer:5m" && row.samples === 60));

  const tooSmall = setupStudySummary(evidenceStudy({ hammerCount: 29 }));
  const smallEntry = tooSmall.evidence["pattern:hammer:5m"];
  assert.equal(smallEntry.samples, 29);
  assert.equal(smallEntry.status, "insufficient");
  assert.equal(tooSmall.review.readyGroups.some((row) => row.id === "pattern:hammer:5m"), false);
  assert.equal(tooSmall.review.next.id, "pattern:hammer:5m");
  assert.equal(tooSmall.review.next.samples, 29);

  const lowRows = Array.from({ length: 55 }, (_, i) => makeRow({ symbol: `L${i}`, at: T0 + i * 1000,
    patterns: ["hammer"], h4: i < 30 ? 1 : null }));
  const lowCell = metricFor(lowRows, 4, T0 + 5 * HOUR);
  assert.equal(lowCell.count, 30);
  assert.equal(lowCell.due, 55);
  assert.equal(lowCell.coveragePct, 54.5);
  assert.equal(attachEvidence(lowCell, { averageNetPercent: 0.5 }).status, "low-coverage");

  const negativeCell = metricFor(Array.from({ length: 30 }, () => ({ at: T0, h4: -1 })), 4, T0 + 5 * HOUR);
  assert.equal(attachEvidence(negativeCell, { averageNetPercent: -0.2 }).status, "negative");
  assert.equal(MIN_PATTERN_SAMPLES, 30);
  assert.equal(PATTERN_VERSION, "pattern-rules-v2");
});

test("meet paduitkomsten: hoogste/laagste beweging, tijd tot doel/stop en welke grens eerst kwam", () => {
  const signal = { closedAt: T0, setups: ["breakout"], patterns: ["hammer"], volumeRatio: 2 };
  const marketAt = (at, bid, ask) => ({
    health: { entryReady: true, scanMode: "market" }, quotes: { AAA: { at, bid, ask } },
    candidates: [{ symbol: "AAA", liquid: true, quote: { at, bid, ask }, setupStudy: signal }]
  });
  const study = updateSetupStudy(null, marketAt(T0, 99.99, 100), T0);
  updateSetupStudy(study, { quotes: { AAA: { at: T0 + 10 * 60000, bid: 102.5, ask: 102.6 } } }, T0 + 10 * 60000);
  updateSetupStudy(study, { quotes: { AAA: { at: T0 + 20 * 60000, bid: 98.5, ask: 98.6 } } }, T0 + 20 * 60000);
  const row = study.observations[0];
  assert.equal(row.path.firstBarrier, "target");
  assert.ok(row.path.targetMs <= 10 * 60000 + 1000);
  assert.ok(row.path.stopMs <= 20 * 60000 + 1000);
  const summary = setupStudySummary(study);
  const cell = summary.baseline[1];
  assert.equal(cell.pathCount, 1);
  assert.equal(cell.targetFirstPct, 100);
  assert.equal(cell.stopFirstPct, 0);
  assert.ok(cell.averageMfePct >= 2.5);
  assert.ok(cell.averageMaePct <= -1.5);
  assert.ok(Math.abs(cell.averageTargetHours - 1 / 6) < 0.01);
});

test("bewaart onafgeronde waarnemingen buiten de 120-rijgrens en archiveert afgeronde rijen", () => {
  const unresolved = Array.from({ length: 130 }, (_, i) => makeRow({ symbol: `U${i}`, at: T0 + i * 1000,
    h1: undefined, h4: undefined, h24: undefined, h72: undefined, path: null }));
  const resolved = Array.from({ length: 4 }, (_, i) => makeRow({ symbol: `A${i}`, at: T0 - DAY + i * 1000,
    h4: 1, path: { samples: 2, mfePct: 2.2, maePct: -0.4, firstBarrier: "target", done: true } }));
  const study = { version: 2, since: T0 - 2 * DAY, observations: [...resolved, ...unresolved] };
  updateSetupStudy(study, {}, T0 + 2 * HOUR);
  assert.equal(study.observations.length, 120);
  assert.equal(study.pending.length, 10);
  assert.equal(study.archive.length, 4);
  assert.ok(study.pending.every((row) => row.symbol.startsWith("U")));
  assert.ok(study.archive.every((row) => row.symbol.startsWith("A")));
  const summary = setupStudySummary(study);
  assert.equal(summary.coverage.observations, 120);
  assert.equal(summary.coverage.pending, 10);
  assert.equal(summary.coverage.archive, 4);
  assert.equal(summary.coverage.rows, 134);
});

test("schaduwadvies legt officiële beslissing naast patroongewogen beslissing zonder order", () => {
  const archive = evidenceStudy().archive;
  const SCAN = T0 + 11 * DAY;
  const q1 = { at: SCAN, bid: 99.9, ask: 100 }, q2 = { at: SCAN, bid: 199.9, ask: 200 };
  const signal = (extra = {}) => ({ closedAt: SCAN - 60000, primaryFrame: "5m", setups: ["breakout"], patterns: ["hammer"], ...extra });
  const candidate = (symbol, quote, extra = {}) => ({ symbol, confirmed: true, baselineConfirmed: true, liquid: true,
    verticalMove: false, externalCheck: { status: "ok" }, technical: { aligned: true, structure: true, volumeConfirmed: true },
    quote, setupStudy: signal(extra) });
  const market = { health: { entryReady: true, scanMode: "market" }, regime: "risk-on",
    quotes: { BUY1: q1, BUY2: q2 }, tracked: {}, candidates: [candidate("BUY1", q1), candidate("BUY2", q2, { bearish: true })] };
  const study = updateSetupStudy({ version: 2, since: T0 - DAY, observations: [], pending: [], archive, shadow: [] }, market, SCAN);
  assert.ok(study.shadow.length >= 2);
  const buy1 = study.shadow.find((row) => row.symbol === "BUY1");
  const buy2 = study.shadow.find((row) => row.symbol === "BUY2");
  assert.equal(buy1.official, "KOOP");
  assert.equal(buy1.shadow, "KOOP");
  assert.equal(buy1.status, "promising");
  assert.equal(buy2.official, "KOOP");
  assert.equal(buy2.shadow, "WACHT");
  const shadow = setupStudySummary(study).shadow;
  assert.equal(shadow.officialBuys.count, 2);
  assert.equal(shadow.shadowBuys.count, 1);
  assert.equal(shadow.shadowAvoided.count, 1);
  assert.equal(shadow.differences, 1);
  assert.equal(shadow.note.includes("Geen uitgevoerde order"), true);
  assert.ok(study.review.readyCount >= 1);

  const synthetic = [
    ...Array.from({ length: 6 }, () => ({ official: "KOOP", shadow: "KOOP", s4: 0 })),
    ...Array.from({ length: 12 }, () => ({ official: "GEEN", shadow: "KOOP", s4: 1 }))
  ];
  const better = summarizeShadow(synthetic, SCAN);
  assert.equal(better.status, "schaduw beter");
  assert.equal(better.resolved4h, 18);
  assert.equal(better.paired.count, 12);
  assert.equal(better.paired.minimumPairs, 10);
  assert.equal(better.paired.deltaPct, 1);
  assert.ok(better.paired.lowPct > 0);
  assert.equal(better.shadowAdded.averageNet4hPct, 1);

  const tooFew = summarizeShadow(Array.from({ length: 9 }, () => ({ official: "GEEN", shadow: "KOOP", s4: 1 })), SCAN);
  assert.equal(tooFew.status, "te weinig paren");
  const notBetter = summarizeShadow(Array.from({ length: 12 }, () => ({ official: "KOOP", shadow: "GEEN", s4: 0.5 })), SCAN);
  assert.equal(notBetter.status, "schaduw niet beter");
  const flat = summarizeShadow(Array.from({ length: 12 }, (_, index) => ({ official: "GEEN", shadow: "KOOP", s4: index % 2 ? 1 : -1 })), SCAN);
  assert.equal(flat.status, "geen duidelijk verschil");
});

test("dossiers krijgen een bewijskaart en elke bot een korte bewijsregel met x/30 bij te weinig data", () => {
  const full = setupStudySummary(evidenceStudy());
  const partial = setupStudySummary(evidenceStudy({ hammerCount: 1, baseCount: 1 }));
  const now = full.asOf;
  const completeTechnical = { available: true,
    fiveMinute: { available: true, close: 100, ema20: 99, ema50: 98 },
    fifteenMinute: { available: true, close: 100, ema20: 99, ema50: 98 },
    oneHour: { available: true, close: 100, ema20: 99, ema50: 98 },
    fourHour: { available: true, close: 100, ema20: 99, ema50: 98 },
    oneDay: { available: true, close: 100, ema20: 99, ema50: 98 } };
  const signal = { closedAt: now - 60000, primaryFrame: "5m", setups: ["breakout"], patterns: ["hammer"],
    frames: { "5m": { setups: ["breakout"], patterns: ["hammer"], volumeRatio: 2 } }, confluence: [], fallback: null };
  const quote = { at: now, bid: 99, ask: 100 };
  const market = { regime: "risk-on", quotes: { ETH: quote },
    tracked: { ETH: { setupStudy: signal, quote, technical: completeTechnical } },
    universeMarkets: [{ symbol: "ETH", price: 99.5, change24h: 1, spreadPct: 0.05, volumeQuote: 1500000 }],
    candidatePool: [] };
  const dossiers = buildCoinDossiers({ market, now, source: "scan", patternStudy: full });
  assert.equal(dossiers.items.ETH.evidence.status, "promising");
  assert.equal(dossiers.items.ETH.evidence.samples, 60);
  const summary = summarizeCoinDossiers(dossiers, { now, patternStudy: full });
  assert.equal(summary.items[0].evidence.status, "promising");
  assert.equal(summary.evidence.promising.includes("ETH"), true);
  for (const key of Object.keys(summary.botBriefs)) {
    assert.match(summary.botBriefs[key], /Patroonbewijs:/, `${key} mist patroonbewijs`);
  }
  assert.match(summary.botBriefs.scout, /kansrijk bewijs/);
  assert.match(summary.botBriefs.sniper, /ETH hamer 5m: kansrijk bewijs \(60×, 4u \+1,00%\)/);

  const weakDossiers = buildCoinDossiers({ market, now, source: "scan", patternStudy: partial });
  const weakSummary = summarizeCoinDossiers(weakDossiers, { now, patternStudy: partial });
  assert.equal(weakDossiers.items.ETH.evidence.status, "insufficient");
  assert.match(weakSummary.botBriefs.scout, /nog geen bewijs \(1\/30\)/);
  assert.match(weakSummary.botBriefs.risk, /geen negatief bewijs/);
  assert.match(buildDossierBriefs(weakDossiers.items ? Object.values(weakDossiers.items) : [], partial).signal, /nog geen bewijs \(1\/30\)/);
});

test("bots gebruiken de bewijskaart en laten officiële paperbotregels ongemoeid", () => {
  const study = setupStudySummary(evidenceStudy());
  const now = study.asOf;
  const completeTechnical = { available: true,
    fiveMinute: { available: true, close: 100, ema20: 99, ema50: 98 },
    fifteenMinute: { available: true, close: 100, ema20: 99, ema50: 98 },
    oneHour: { available: true, close: 100, ema20: 99, ema50: 98 },
    fourHour: { available: true, close: 100, ema20: 99, ema50: 98 },
    oneDay: { available: true, close: 100, ema20: 99, ema50: 98 } };
  const signal = { closedAt: now - 60000, primaryFrame: "5m", setups: ["breakout"], patterns: ["hammer"],
    frames: { "5m": { setups: ["breakout"], patterns: ["hammer"], volumeRatio: 2 } }, confluence: [], fallback: null };
  const quote = { at: now, bid: 99, ask: 100 };
  const dossiers = buildCoinDossiers({ market: { regime: "risk-on", quotes: { ETH: quote },
    tracked: { ETH: { setupStudy: signal, quote, technical: completeTechnical } },
    universeMarkets: [{ symbol: "ETH", price: 99.5, change24h: 1, spreadPct: 0.05, volumeQuote: 1500000 }],
    candidatePool: [] }, now, source: "scan", patternStudy: study });
  const coinDossiers = summarizeCoinDossiers(dossiers, { now, patternStudy: study });
  const baseMarket = (symbol, change24h) => ({ symbol, market: `${symbol}-EUR`, bid: 100, ask: 100.05, mid: 100.02,
    price: 100.02, change24h, spreadPct: 0.05, volumeQuote: 5000000, timestamp: T0 - 5000 });
  const markets = [baseMarket("BTC", 1.5), baseMarket("ETH", 2), baseMarket("SOL", 3)];
  const agents = evaluateAgents({ now: T0, selected: "ETH", selectedMarket: markets[1], markets,
    technical: { available: true, aligned: false, structure: false, volumeConfirmed: false,
      fiveMinute: { available: true, bullish: false, rsi: 55, volumeRatio: 1 }, oneHour: { available: true, close: 99, ema20: 100 } },
    orderBook: { available: false }, flow: { available: false }, portfolio: { position: null, pending: null },
    governor: { allowed: true, openPositions: 0, rules: { maxPositions: 1 }, checks: {} },
    planner: { ready: true, streak: 12, lastAt: T0 - 30000 }, ledgerReadOk: true, ledger: { paused: false }, mode: "paper",
    signals: { configured: false, inbox: { signals: [], seen: [] }, audit: { ok: true } },
    strategyReport: null, journal: null, coinDossiers, patternStudy: study });
  const sniper = agents.find((agent) => agent.id === "sniper");
  const finding = sniper.findings.find((row) => row.key === "patroonmeting");
  assert.ok(finding);
  assert.match(finding.value, /kansrijk bewijs/);
  assert.match(finding.value, /60×/);
  assert.equal(finding.tone, "positive");
  const patternFinding = sniper.findings.find((row) => row.key === "patronen");
  assert.match(patternFinding.value, /kansrijk bewijs/);
  const packetFinding = sniper.findings.find((row) => row.key === "patroonbewijs");
  assert.ok(packetFinding);
  assert.match(packetFinding.value, /versie pattern-rules-v2/);
  assert.match(packetFinding.value, /stand /);
  assert.match(packetFinding.value, /dekking/);
  assert.match(coinDossiers.botEvidencePackets.sniper.text, /ETH · hamer 5m/);
  assert.equal(Object.keys(coinDossiers.botEvidencePackets).length, 10);
  assert.ok(agents.every((agent) => agent.evidencePacket && agent.evidencePacket.version === 1));
  const { journal } = updateJournal(null, agents, T0 + 1000);
  const logged = journal.entries.find((entry) => entry.agentId === "sniper");
  assert.ok(logged?.patternEvidence);
  assert.match(logged.evidence, /Patroonbewijs pattern-rules-v2/);
  const partialStudy = setupStudySummary(evidenceStudy({ hammerCount: 1, baseCount: 1 }));
  const partialDossiers = buildCoinDossiers({ market: { regime: "risk-on", quotes: { ETH: quote },
    tracked: { ETH: { setupStudy: { ...signal, closedAt: partialStudy.asOf - 60000 }, quote, technical: completeTechnical } },
    universeMarkets: [{ symbol: "ETH", price: 99.5, change24h: 1, spreadPct: 0.05, volumeQuote: 1500000 }],
    candidatePool: [] }, now: partialStudy.asOf, source: "scan", patternStudy: partialStudy });
  const partialPackets = summarizeCoinDossiers(partialDossiers, { now: partialStudy.asOf,
    patternStudy: partialStudy }).botEvidencePackets;
  assert.equal(partialPackets.chief.neutral, true);
  assert.match(partialPackets.chief.text, /geen bewijs|nog geen bewijs/);
  assert.match(partialPackets.chief.text, /versie pattern-rules-v2/);
  assert.match(partialPackets.chief.text, /dekking/);
});

test("patroonreview geeft eenmalig een urgente melding van prioriteit 2 en de beslisregel toont review, dekking en schaduw", () => {
  assert.ok(URGENT_KINDS.includes("pattern_review_ready"));
  assert.equal(priorityFor("pattern_review_ready"), 2);
  const state = { research: { setupStudy: { review: { version: "pattern-rules-v2", at: T0, readyCount: 1,
    readyGroups: [{ id: "pattern:hammer:5m", label: "hamer 5m", samples: 32, status: "promising", statusLabel: "kansrijk bewijs", net4hPct: 0.8, edgePct: 0.4 }] } } } };
  const first = cronAlertItems(state, { now: T0, env: {} });
  const alert = first.items.find((item) => item.kind === "pattern_review_ready");
  assert.ok(alert);
  assert.match(alert.title, /review/i);
  assert.match(alert.text, /hamer 5m/);
  assert.match(alert.text, /32×/);
  const second = cronAlertItems({ ...state, alertState: first.alertState }, { now: T0 + 60000, env: {} });
  assert.equal(second.items.some((item) => item.kind === "pattern_review_ready"), false);

  const summary = setupStudySummary(evidenceStudy());
  const extras = buildDeskExtras({ patternStudy: summary, now: T0 + 5 * HOUR });
  assert.equal(extras.decisionGate.officialRulesUnchanged, true);
  assert.equal(extras.decisionGate.readyToReview, true);
  assert.equal(extras.decisionGate.patterns.version, "pattern-rules-v2");
  assert.equal(extras.decisionGate.patterns.review.readyCount >= 1, true);
  assert.equal(extras.decisionGate.patterns.review.readyGroups[0].label, "hamer 5m");
  assert.ok(extras.decisionGate.patterns.coverage.rows >= 60);
  assert.equal(extras.decisionGate.patterns.shadow.count, 0);
  assert.match(extras.decisionGate.note, /nooit automatisch/i);
});

test("bovenkaart Kansen & aankopen en inzichten tonen status, kansen, bewijs, dekking en schaduw", () => {
  const summary = setupStudySummary(evidenceStudy());
  const base = {
    selected: "ETH",
    markets: [{ symbol: "ETH", price: 100, mid: 100 }],
    portfolio: { position: null, pending: null, netPnl: 0, closedTrades: 0 },
    coinDossiers: { items: [
      { symbol: "ETH", verdict: "wacht", verdictLabel: "wacht", needed: ["volume 1,5×"],
        evidence: { status: "insufficient", samples: 12, minimumSamples: 30 },
        plan: { valid: true, entry: 100, stop: 98, target: 106 } },
      { symbol: "SOL", verdict: "technisch-klaar", verdictLabel: "technisch klaar", needed: [],
        evidence: { status: "promising", samples: 34, minimumSamples: 30 } }
    ] },
    patternStudy: summary
  };
  const noBuy = opportunityHtml(base, T0 + 5 * HOUR);
  assert.match(noBuy, /KANSEN &amp; AANKOPEN/);
  assert.match(noBuy, /Geen aankoop/);
  assert.match(noBuy, /De paperbot wacht op een bevestigde setup/);
  assert.match(noBuy, /Top-kansen om te volgen/);
  assert.match(noBuy, /SOL\/EUR/);
  assert.match(noBuy, /technisch klaar/);
  assert.match(noBuy, /kansrijk bewijs \(34×\)/);
  assert.match(noBuy, /nog geen bewijs \(12\/30\)/);
  assert.match(noBuy, /review-gereed/);
  assert.match(noBuy, /95%/);
  assert.match(noBuy, /data-now-jump="dossiers"/);
  assert.match(noBuy, /data-now-jump="insights"/);
  assert.match(noBuy, /Alleen observatie/);

  const holding = opportunityHtml({ ...base, portfolio: { position: { symbol: "SOL", entry: 52, mark: 54, stop: 51, target: 56, openPnlPct: 3.85 }, pending: null } }, T0 + 5 * HOUR);
  assert.match(holding, /Open positie SOL\/EUR/);
  assert.match(holding, /\+3,85%/);
  assert.match(holding, /data-now-jump="position-detail"/);
  assert.doesNotMatch(holding, /Geen aankoop/);
  const pending = opportunityHtml({ ...base, markets: [{ symbol: "ETH", price: 101, mid: 101 }],
    portfolio: { position: null, pending: { symbol: "ETH", entryLow: 100, entry: 101, stop: 98, target: 108, expiresAt: T0 + 5 * HOUR + 600000 } } }, T0 + 5 * HOUR);
  assert.match(pending, /Koopzone ETH\/EUR/);
  assert.match(pending, /Wacht op instap/);
  assert.match(pending, /Koopzone verloopt/);

  const patternHtml = patternStudyHtml(summary);
  assert.match(patternHtml, /Dekking:/);
  assert.match(patternHtml, /Review \(pattern-rules-v2\):/);
  assert.match(patternHtml, /kansrijk bewijs/);
  assert.match(patternHtml, /95%-band/);
  assert.match(patternHtml, /Schaduwadvies \(observatie\):/);
  const stabilityRows = [
    ...Array.from({ length: 30 }, (_, i) => makeRow({ symbol: `S${i}`, at: T0 + i * 1000, patterns: ["hammer"], h4: 1 })),
    ...Array.from({ length: 5 }, (_, i) => makeRow({ symbol: `P${i}`, at: T0 - 8 * DAY + i * 1000, patterns: ["hammer"], h4: 0 }))
  ];
  const stabilitySummary = setupStudySummary(makeStudy(stabilityRows));
  const stab = stabilitySummary.evidence["pattern:hammer:5m"].stability;
  assert.equal(stab.previousCount, 5);
  assert.ok(Number.isFinite(stab.deltaPct));
  assert.match(patternStudyHtml(stabilitySummary), /7d .* vs vorige 7d/);
  const gateHtml = decisionGateHtml(buildDeskExtras({ patternStudy: summary, now: T0 + 5 * HOUR }).decisionGate);
  assert.match(gateHtml, /Review:/);
  assert.match(gateHtml, /Dekking:/);
  assert.match(gateHtml, /Schaduwadvies:/);
});

test("dagrollups bewaren groepen die uit het ruwe archief verdwijnen en tellen mee in basislijn en bewijs", () => {
  const rows = [
    ...Array.from({ length: 5 }, (_, i) => makeRow({ symbol: `R${i}`, at: T0 - 100 * DAY + i * 1000,
      patterns: ["hammer"], frames: [{ frame: "5m", setups: [], patterns: ["hammer"] }], h4: 2,
      path: { done: true, samples: 1 }, rulePath: { done: true, samples: 0 } })),
    ...Array.from({ length: 720 }, (_, i) => makeRow({ symbol: `B${i}`, at: T0 - 90 * DAY + i * 1000,
      h4: 0, path: { done: true, samples: 1 }, rulePath: { done: true, samples: 0 } }))
  ];
  const study = { version: 2, since: T0 - 110 * DAY, patternVersion: PATTERN_VERSION,
    observations: [], pending: [], archive: rows, shadow: [] };
  const now = T0 + HOUR;
  updateSetupStudy(study, {}, now);
  assert.equal(study.archive.length, 720);
  assert.equal(study.rollups.rows, 5);
  assert.equal(study.rollups.version, ROLLUP_VERSION);
  const hammerCell = Object.values(study.rollups.cells).find((cell) => cell.id === "pattern:hammer:5m");
  assert.ok(hammerCell);
  assert.equal(hammerCell.coins.length, 5);
  assert.ok(Object.keys(study.rollups.cells).some((key) => key.startsWith("pattern:hammer:5m|")));
  assert.ok(Object.keys(study.rollups.baseline).length >= 1);
  const oldRollups = setupStudySummary({ ...study, rollups: { ...study.rollups, version: 1 } });
  assert.equal(oldRollups.coverage.rollupRows, 0);
  assert.equal(oldRollups.count, 720);
  const summary = setupStudySummary(study);
  assert.equal(summary.coverage.rollupRows, 5);
  assert.equal(summary.coverage.historyRows, 725);
  assert.equal(summary.count, 725);
  assert.equal(summary.baseline[4].count, 725);
  assert.equal(summary.evidence["pattern:hammer:5m"].samples, 5);
  assert.ok(summary.evidence["pattern:hammer:5m"].rollupCells >= 1);
  assert.equal(summary.evidence["pattern:hammer:5m"].baselineMatched, true);
});

test("hertimevenster geeft drie uur en de cron meet pad en horizon ook bij een gelijke analyseronde", () => {
  assert.equal(HORIZON_GRACE_MS, 3 * 60 * 60000);
  const quote = { at: T0, bid: 99, ask: 100 };
  const signal = { closedAt: T0, primaryFrame: "5m", setups: ["breakout"], patterns: ["hammer"], volumeRatio: 2 };
  const marketAt = (at, q) => ({ health: { entryReady: true, scanMode: "market" }, quotes: { ETH: q },
    candidates: [{ symbol: "ETH", liquid: true, quote: q, setupStudy: signal }] });
  const study = updateSetupStudy(null, marketAt(T0, quote), T0);
  assert.equal(hasOpenSetupRows(study, T0), true);
  const state = { research: { setupStudy: study } };
  const later = { quotes: { ETH: { at: T0 + 10 * 60000, bid: 102, ask: 102.1 } } };
  assert.equal(refreshSetupStudy(state, later, T0 + 10 * 60000), true);
  assert.ok(study.observations[0].path.samples >= 1);
  assert.ok(hasOpenSetupRows(study, T0 + 10 * 60000));
  assert.equal(hasOpenSetupRows(study, T0 + 72 * HOUR + HORIZON_GRACE_MS + 1), false);

  // Een gemiste 1u-peiling mag tot drie uur later worden ingehaald; de
  // vertraging staat op de rij en in de horizoncel. Daarna blijft de cel leeg.
  const late = updateSetupStudy(null, marketAt(T0, quote), T0);
  updateSetupStudy(late, { quotes: { ETH: { at: T0 + 3 * HOUR, bid: 101, ask: 102 } } }, T0 + 3 * HOUR);
  assert.ok(Number.isFinite(late.observations[0].h1));
  assert.equal(late.observations[0].quoteDelays.h1, 2 * HOUR);
  const lateCell = setupStudySummary(late).baseline[1];
  assert.equal(lateCell.delayed, 1);
  assert.equal(lateCell.averageDelayMs, 2 * HOUR);
  const missed = updateSetupStudy(null, marketAt(T0, quote), T0);
  updateSetupStudy(missed, { quotes: {} }, T0 + HOUR + HORIZON_GRACE_MS + 1);
  assert.equal(missed.observations[0].h1, null);
  assert.equal(missed.observations[0].misses, 1);
});

test("eerlijke basislijn vergelijkt op regime, eist minimaal effect, corrigeert de grens en waarschuwt bij lage dekking", () => {
  const hammer = Array.from({ length: 30 }, (_, i) => makeRow({ symbol: `H${i}`, at: T0 + i * 1000,
    patterns: ["hammer"], regime: "risk-on", h4: 1 }));
  const baseOn = Array.from({ length: 30 }, (_, i) => makeRow({ symbol: `B${i}`, at: T0 + i * 1000, regime: "risk-on", h4: 0 }));
  const baseOff = Array.from({ length: 30 }, (_, i) => makeRow({ symbol: `O${i}`, at: T0 + i * 1000, regime: "risk-off", h4: -2 }));
  const summary = setupStudySummary(makeStudy([...hammer, ...baseOn, ...baseOff]));
  const entry = summary.evidence["pattern:hammer:5m"];
  assert.equal(entry.horizons[4].baselinePct, 0.5);
  assert.equal(entry.edgePct, 0.5);
  assert.equal(entry.minEdgePct, MIN_EDGE_PCT);
  assert.ok(entry.familySize >= 1);
  assert.ok(Number.isFinite(entry.horizons[4].adjustedLowPct));
  assert.equal(summary.minimumEdgePct, MIN_EDGE_PCT);
  const lowEdge = setupStudySummary(makeStudy([...hammer.map((row) => ({ ...row, h4: 0.49 })), ...baseOn, ...baseOff]));
  assert.notEqual(lowEdge.evidence["pattern:hammer:5m"].status, "promising");
  const missing = Array.from({ length: 20 }, (_, i) => makeRow({ symbol: `M${i}`, at: T0 + i * 1000,
    patterns: ["hammer"], h4: undefined }));
  const lowCoverage = setupStudySummary(makeStudy([...hammer, ...baseOn, ...baseOff, ...missing]));
  const covered = lowCoverage.evidence["pattern:hammer:5m"].horizons[4];
  assert.equal(covered.biasWarning, true);
  assert.ok(covered.coverageGapPct <= -15);
});

test("paperbotpad volgt stop en doel netto na kosten naast de vaste bruto benchmark", () => {
  const signal = { closedAt: T0, primaryFrame: "5m", setups: ["breakout"], patterns: ["hammer"], volumeRatio: 2 };
  const quote = { at: T0, bid: 99, ask: 100 };
  const plan = { valid: true, entry: 100, stop: 98, target: 102 };
  const market = { health: { entryReady: true, scanMode: "market" }, quotes: { ETH: quote },
    candidates: [{ symbol: "ETH", liquid: true, quote, plan, setupStudy: signal }] };
  const study = updateSetupStudy(null, market, T0);
  const row = study.observations[0];
  assert.equal(row.plan.target, 102);
  assert.equal(row.rulePath.active, true);
  updateSetupStudy(study, { quotes: { ETH: { at: T0 + 10 * 60000, bid: 103, ask: 103.1 } } }, T0 + 10 * 60000);
  assert.equal(row.rulePath.firstBarrier, "target");
  assert.ok(row.rulePath.targetNetPct > 0);
  assert.equal(row.path.firstBarrier, "stop"); // de oude +2%/-1% bruto benchmark raakt bij -2% direct de stop
  const cell = setupStudySummary({ ...study, updatedAt: T0 + 5 * HOUR }).evidence["pattern:hammer:5m"].horizons[4];
  assert.equal(cell.rulePathCount, 1);
  assert.ok(Number.isFinite(cell.ruleAverageMfeNetPct));
  assert.equal(cell.ruleTargetFirstPct, 100);
});

test("patroonversie reset de meetbasis, reviewbesluiten worden begrensd en drift geeft een melding", () => {
  const decisions = addPatternReviewDecision(null, { groupId: "pattern:hammer:5m", label: "hamer 5m",
    version: PATTERN_VERSION, action: "observe", origin: "test", at: T0 });
  assert.equal(decisions.length, 1);
  assert.match(decisions[0].actionLabel, /observeren/);
  assert.equal(addPatternReviewDecision(decisions, { groupId: "pattern:hammer:5m", action: "onbekend", at: T0 + 1 }).length, 1);
  assert.match(normalizePatternReviewDecisions([{ groupId: "x", action: "trial", at: T0 }])[0].actionLabel, /proef/);
  const summary = setupStudySummary(evidenceStudy());
  summary.reviewDecisions = decisions;
  const extras = buildDeskExtras({ patternStudy: summary, now: T0 + 5 * HOUR });
  assert.equal(extras.decisionGate.patterns.reviewDecisions.length, 1);
  assert.equal(extras.decisionGate.patterns.minimumEdgePct, MIN_EDGE_PCT);
  const html = patternStudyHtml(summary);
  assert.match(html, /data-pattern-review="pattern:hammer:5m"/);
  assert.match(html, /data-pattern-action="observe"/);
  assert.match(html, /Laatste besluit: alleen observeren/);
  assert.match(html, /Reviewbesluiten:/);
  assert.match(html, /Eerlijke basislijn:/);

  const oldVersion = makeStudy(evidenceStudy().archive, { updatedAt: T0 + 5 * HOUR });
  oldVersion.patternVersion = "pattern-rules-v1";
  oldVersion.rollups = { version: 1, rows: 3, cells: { old: { id: "pattern:hammer:5m" } }, baseline: {} };
  const resetAt = T0 + 6 * HOUR;
  updateSetupStudy(oldVersion, {}, resetAt);
  assert.equal(oldVersion.patternVersion, PATTERN_VERSION);
  assert.equal(oldVersion.patternBaselineAt, resetAt);
  assert.equal(oldVersion.rollups, null);
  assert.equal(Object.keys(setupStudySummary(oldVersion).evidence).length, 0);

  assert.equal(priorityFor("pattern_drift"), 3);
  const state = { research: { setupStudy: { patternVersion: PATTERN_VERSION, review: { drift: { count: 1,
    items: [{ id: "pattern:hammer:5m", label: "hamer 5m", kind: "stability", detail: "7d -1% vs vorige 7d +0,5%" }] } } } } };
  const alerts = cronAlertItems(state, { now: T0, env: {} });
  const drift = alerts.items.find((item) => item.kind === "pattern_drift");
  assert.ok(drift);
  assert.match(drift.text, /hamer 5m/);
  assert.match(drift.text, /officiële regels blijven ongewijzigd/);
  const again = cronAlertItems({ ...state, alertState: alerts.alertState }, { now: T0 + 60000, env: {} });
  assert.equal(again.items.some((item) => item.kind === "pattern_drift"), false);
});

test("kansen zijn klikbaar met eigen bewijs, patroonbewijs klapt op mobiel dicht en Nu doen houdt drie rijen", async () => {
  const summary = setupStudySummary(evidenceStudy());
  const base = {
    selected: "ETH", markets: [{ symbol: "ETH", price: 100, mid: 100 }],
    portfolio: { position: null, pending: null, netPnl: 0, closedTrades: 0 },
    coinDossiers: { items: [
      { symbol: "ETH", verdict: "wacht", verdictLabel: "wacht", needed: ["volume 1,5×"],
        evidence: { status: "promising", samples: 30, minimumSamples: 30, text: "hamer 5m: kansrijk bewijs · 4u +1,00% netto" } },
      { symbol: "SOL", verdict: "wacht", verdictLabel: "wacht", needed: [],
        evidence: { status: "insufficient", samples: 4, minimumSamples: 30, text: "hamer 1h: nog geen bewijs (4/30)" } },
      { symbol: "ADA", verdict: "wacht", verdictLabel: "wacht", needed: [], evidence: null }
    ] },
    patternStudy: { ...summary, shadow: { count: 4, resolved4h: 3, differences: 1,
      status: "te weinig paren", paired: { count: 2, minimumPairs: 10, deltaPct: 0.5 } } }
  };
  const html = opportunityHtml(base, T0 + 5 * HOUR);
  assert.match(html, /class="opp-chance-btn" data-opp-symbol="ETH"/);
  assert.match(html, /data-opp-symbol="SOL"/);
  assert.match(html, /Bewijs bij deze kans/);
  assert.match(html, /hamer 5m: kansrijk bewijs/);
  assert.match(html, /<details class="opp-col opp-evidence" open>/);
  assert.match(html, /Basislijn/);
  assert.match(html, /gepaarde paren/);
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.opp-chance:nth-child\(n\+3\) \{ display: none; \}/);
  const deskSrc = readFileSync(new URL("../public/desk.js", import.meta.url), "utf8");
  assert.match(deskSrc, /\[data-opp-symbol\]/);
  const nextSrc = readFileSync(new URL("../public/next-ui.js", import.meta.url), "utf8");
  assert.match(nextSrc, /syncOppDetails/);
  const { deskNowHtml } = await import("../public/next-ui.js");
  const nowHtml = deskNowHtml(base, T0 + 5 * HOUR);
  assert.equal((nowHtml.match(/class="now-row"/g) || []).length, 3);
});

test("kansrijk bewijs eist 6 munten, 5 dagen en bevestiging na de eerste 30 metingen", () => {
  assert.equal(MIN_PATTERN_COINS, 6);
  assert.equal(MIN_PATTERN_DAYS, 5);
  const base = (count = 60, step = 4 * HOUR) => Array.from({ length: count }, (_, i) =>
    makeRow({ symbol: `B${i % 8}`, at: T0 + i * step, h4: 0 }));
  const hammer = (count, step, symbols = 8) => Array.from({ length: count }, (_, i) =>
    makeRow({ symbol: `H${i % symbols}`, at: T0 + i * step, patterns: ["hammer"], h4: 1 }));

  const fewCoins = setupStudySummary(makeStudy([...hammer(60, 4 * HOUR, 3), ...base()], { updatedAt: T0 + 12 * DAY }));
  const coinEntry = fewCoins.evidence["pattern:hammer:5m"];
  assert.equal(coinEntry.coins, 3);
  assert.equal(coinEntry.status, "limited");
  assert.equal(coinEntry.statusLabel, "beperkte data");
  assert.equal(coinEntry.confirmed, true);

  const oneDay = setupStudySummary(makeStudy([...hammer(60, 1000), ...base(60, 1000)], { updatedAt: T0 + 5 * HOUR }));
  const dayEntry = oneDay.evidence["pattern:hammer:5m"];
  assert.equal(dayEntry.days, 1);
  assert.equal(dayEntry.status, "limited");
  assert.equal(dayEntry.statusLabel, "beperkte data");

  const onlyThirty = setupStudySummary(makeStudy([...hammer(30, 8 * HOUR), ...base(30, 8 * HOUR)], { updatedAt: T0 + 12 * DAY }));
  const unconfirmed = onlyThirty.evidence["pattern:hammer:5m"];
  assert.equal(unconfirmed.samples, 30);
  assert.equal(unconfirmed.confirmation.samples, 0);
  assert.equal(unconfirmed.confirmed, false);
  assert.equal(unconfirmed.status, "unconfirmed");
  assert.equal(unconfirmed.statusLabel, "nog niet bevestigd");
});

test("terugvalrijen en een negatief gemeten regime leveren geen kansrijk bewijs", () => {
  const base = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `B${i % 8}`, at: T0 + i * 4 * HOUR, h4: 0 }));
  const fallbackHammer = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `H${i % 8}`, at: T0 + i * 4 * HOUR,
    patterns: ["hammer"], primaryFrame: "15m", fallback: "15m",
    frames: [{ frame: "15m", setups: [], patterns: ["hammer"] }], h4: 1 }));
  const fallbackSummary = setupStudySummary(makeStudy([...fallbackHammer, ...base], { updatedAt: T0 + 12 * DAY }));
  const fallbackEntry = fallbackSummary.evidence["fallback:pattern:hammer:15m"];
  assert.ok(fallbackEntry);
  assert.equal(fallbackEntry.limitedData, true);
  assert.equal(fallbackEntry.status, "limited");
  assert.equal(fallbackEntry.statusLabel, "beperkte data");

  const offHammer = Array.from({ length: 10 }, (_, i) => makeRow({ symbol: `H${i % 8}`, at: T0 + i * 4 * HOUR,
    patterns: ["hammer"], regime: "risk-off", h4: -1 }));
  const onHammer = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `H${i % 8}`, at: T0 + (10 + i) * 4 * HOUR,
    patterns: ["hammer"], regime: "risk-on", h4: 1 }));
  const offBase = Array.from({ length: 10 }, (_, i) => makeRow({ symbol: `O${i % 8}`, at: T0 + i * 4 * HOUR,
    regime: "risk-off", h4: 0 }));
  const onBase = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `C${i % 8}`, at: T0 + (10 + i) * 4 * HOUR,
    regime: "risk-on", h4: 0 }));
  const regimeSummary = setupStudySummary(makeStudy([...offHammer, ...onHammer, ...offBase, ...onBase], { updatedAt: T0 + 12 * DAY }));
  const regimeEntry = regimeSummary.evidence["pattern:hammer:5m"];
  assert.equal(regimeEntry.confirmed, true);
  assert.equal(regimeEntry.regimeConflict, true);
  assert.ok(regimeEntry.negativeRegimes.includes("risk-off"));
  assert.equal(regimeEntry.status, "regime-conflict");
  assert.equal(regimeEntry.statusLabel, "niet in elk regime");
});

test("verouderde dossiers, datagaten en terugvalmunten krijgen beperkte data in plaats van kansrijk bewijs", () => {
  const full = setupStudySummary(evidenceStudy());
  const now = full.asOf;
  const completeTechnical = { available: true,
    fiveMinute: { available: true, close: 100, ema20: 99, ema50: 98 },
    fifteenMinute: { available: true, close: 100, ema20: 99, ema50: 98 },
    oneHour: { available: true, close: 100, ema20: 99, ema50: 98 },
    fourHour: { available: true, close: 100, ema20: 99, ema50: 98 },
    oneDay: { available: true, close: 100, ema20: 99, ema50: 98 } };
  const build = (at, technical = completeTechnical, extraSignal = {}) => {
    const signal = { closedAt: at - 60000, primaryFrame: "5m", setups: ["breakout"], patterns: ["hammer"],
      frames: { "5m": { setups: ["breakout"], patterns: ["hammer"], volumeRatio: 2 } }, confluence: [], fallback: null, ...extraSignal };
    const quote = { at, bid: 99, ask: 100 };
    const dossiers = buildCoinDossiers({ market: { regime: "risk-on", quotes: { ETH: quote },
      tracked: { ETH: { setupStudy: signal, quote, technical } },
      universeMarkets: [{ symbol: "ETH", price: 99.5, change24h: 1, spreadPct: 0.05, volumeQuote: 1500000 }],
      candidatePool: [] }, now: at, source: "scan", patternStudy: full });
    return summarizeCoinDossiers(dossiers, { now, patternStudy: full });
  };

  const stale = build(now - 20 * 60000);
  assert.equal(stale.items[0].fresh, false);
  assert.equal(stale.items[0].evidence.status, "limited");
  assert.equal(stale.items[0].evidence.statusLabel, "beperkte data");
  assert.ok(stale.items[0].evidence.limitedReasons.includes("verouderd dossier"));
  assert.match(stale.botBriefs.sniper, /beperkte data/);

  const gapTechnical = { ...completeTechnical, oneDay: { available: false } };
  const gap = build(now, gapTechnical);
  assert.equal(gap.items[0].dataQuality.status, "datagat");
  assert.equal(gap.items[0].evidence.status, "limited");
  assert.ok(gap.items[0].evidence.limitedReasons.includes("datagat"));
  assert.equal(gap.botEvidencePackets.scout.neutral, true);
  assert.match(gap.botEvidencePackets.scout.text, /beperkte data/);

  const fallback = build(now, completeTechnical, { fallback: { used: true, frame: "15m", missing: ["5m"] } });
  assert.equal(fallback.items[0].fallback.used, true);
  assert.equal(fallback.items[0].evidence.status, "limited");
  assert.ok(fallback.items[0].evidence.limitedReasons.includes("terugval timeframe"));
});

test("reviewbesluiten halen de positieve toon weg en tonen een verwijzing naar een aparte proef", () => {
  const baseSummary = setupStudySummary(evidenceStudy());
  const now = baseSummary.asOf;
  const completeTechnical = { available: true,
    fiveMinute: { available: true, close: 100, ema20: 99, ema50: 98 },
    fifteenMinute: { available: true, close: 100, ema20: 99, ema50: 98 },
    oneHour: { available: true, close: 100, ema20: 99, ema50: 98 },
    fourHour: { available: true, close: 100, ema20: 99, ema50: 98 },
    oneDay: { available: true, close: 100, ema20: 99, ema50: 98 } };
  const run = (action, note = null) => {
    const decisions = addPatternReviewDecision(null, { groupId: "pattern:hammer:5m", label: "hamer 5m",
      version: PATTERN_VERSION, action, note, origin: "test", at: now });
    const study = { ...baseSummary, reviewDecisions: decisions };
    const signal = { closedAt: now - 60000, primaryFrame: "5m", setups: ["breakout"], patterns: ["hammer"],
      frames: { "5m": { setups: ["breakout"], patterns: ["hammer"], volumeRatio: 2 } }, confluence: [], fallback: null };
    const quote = { at: now, bid: 99, ask: 100 };
    const dossiers = buildCoinDossiers({ market: { regime: "risk-on", quotes: { ETH: quote },
      tracked: { ETH: { setupStudy: signal, quote, technical: completeTechnical } },
      universeMarkets: [{ symbol: "ETH", price: 99.5, change24h: 1, spreadPct: 0.05, volumeQuote: 1500000 }],
      candidatePool: [] }, now, source: "scan", patternStudy: study });
    const summary = summarizeCoinDossiers(dossiers, { now, patternStudy: study });
    return { study, summary };
  };

  const observe = run("observe");
  assert.equal(observe.summary.items[0].evidence.status, "promising");
  assert.equal(observe.summary.items[0].evidence.tone, "neutral");
  assert.match(observe.summary.items[0].evidence.text, /alleen observeren/);
  const observePacket = Object.values(observe.summary.botEvidencePackets).find((packet) => packet.group?.tagId === "pattern:hammer:5m");
  assert.ok(observePacket);
  assert.equal(observePacket.tone, "neutral");
  assert.equal(observePacket.neutral, true);
  assert.match(observePacket.text, /alleen observeren/);
  const observeHtml = patternStudyHtml(observe.study);
  assert.match(observeHtml, /opp-chip ">kansrijk bewijs<\/span> <span class="opp-chip">alleen observeren/);

  const trial = run("trial", "proef 7d");
  assert.match(trial.summary.items[0].evidence.text, /verwijzing: aparte proef \(proef 7d\)/);
  const trialPacket = Object.values(trial.summary.botEvidencePackets).find((packet) => packet.group?.tagId === "pattern:hammer:5m");
  assert.ok(trialPacket);
  assert.equal(trialPacket.reference, "aparte proef");
  assert.equal(trialPacket.tone, "warning");
  assert.match(trialPacket.text, /verwijzing: aparte proef \(proef 7d\)/);
  assert.match(patternStudyHtml(trial.study), /verwijzing: aparte proef/);
});

test("schaduwadvies toont vaste varianten naast elkaar en de wachttijd tot 10 paren", () => {
  const rows = Array.from({ length: 4 }, (_, i) => ({ at: T0 + i * DAY, official: "GEEN", shadow: "KOOP",
    variants: { strict: "KOOP", loose: "KOOP", evidenceGate: "WACHT" }, s4: 1 }));
  const shadow = summarizeShadow(rows, T0 + 10 * DAY);
  assert.equal(shadow.variants.length, 3);
  const loose = shadow.variants.find((row) => row.key === "loose");
  const gate = shadow.variants.find((row) => row.key === "evidenceGate");
  assert.equal(loose.paired.count, 4);
  assert.equal(loose.status, "te weinig paren");
  assert.equal(gate.paired.count, 0);
  assert.equal(shadow.wait.pairs, 4);
  assert.equal(shadow.wait.remainingPairs, 6);
  assert.equal(shadow.wait.observedDays, 10);
  assert.equal(shadow.wait.pairsPerDay, 0.4);
  assert.equal(shadow.wait.estimatedDays, 15);
});

test("elke kans toont één bewijspad met dossier, kaartje, botpakketten, reviewknop en tempo", () => {
  const summary = setupStudySummary(evidenceStudy());
  const study = { ...summary, reviewDecisions: [] };
  const base = {
    selected: "ETH", markets: [{ symbol: "ETH", price: 100, mid: 100 }],
    portfolio: { position: null, pending: null, netPnl: 0, closedTrades: 0 },
    coinDossiers: {
      items: [{ symbol: "ETH", verdict: "wacht", verdictLabel: "wacht", needed: ["volume 1,5×"],
        evidence: { tagId: "pattern:hammer:5m", label: "hamer 5m", status: "promising", statusLabel: "kansrijk bewijs",
          samples: 60, minimumSamples: 30, coveragePct: 100, coins: 8, days: 10,
          samplesPerDay: 6, daysToMinimum: 0, text: "hamer 5m: kansrijk bewijs · 4u +1,00% netto",
          alternatives: [{ label: "uitbraak 5m", status: "below-baseline", statusLabel: "onder basislijn", samples: 12 }],
          costSensitivity: { breakEvenCostPct: 1.2, scenarios: [{ costPct: 2, averageNetPct: -0.8 }] } } }],
      botEvidencePackets: { scout: { text: "SCOUT: marktbreed · hamer 5m: kansrijk bewijs",
        group: { tagId: "pattern:hammer:5m", label: "ETH · hamer 5m" } } }
    },
    patternStudy: study
  };
  const html = opportunityHtml(base, summary.asOf);
  assert.match(html, /Bewijs bij deze kans/);
  assert.match(html, /Muntdossier bekijken/);
  assert.match(html, /data-opp-symbol="ETH"/);
  assert.match(html, /SCOUT: marktbreed/);
  assert.match(html, /data-pattern-review="pattern:hammer:5m"/);
  assert.match(html, /data-pattern-action="observe"/);
  assert.match(html, /tempo 6,0 metingen\/dag/);
  assert.match(html, /Ook toepasselijk/);
  assert.match(html, /omslagpunt 1,20%/);
  const patternHtml = patternStudyHtml(study);
  assert.match(patternHtml, /Tempo:/);
  assert.match(patternHtml, /metingen\/dag/);
  assert.match(patternHtml, /Aandacht/);
  assert.match(html, /data-pattern-snapshot=/);
});

test("bevestiging overleeft opschonen doordat dagtotalen de eerste 30 en latere metingen bewaren", () => {
  const hammer = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `H${i % 8}`, at: T0 + i * 4 * HOUR,
    patterns: ["hammer"], h4: 1 }));
  const base = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `B${i % 8}`, at: T0 + i * 4 * HOUR, h4: 0 }));
  const filler = Array.from({ length: 700 }, (_, i) => makeRow({ symbol: `F${i % 8}`, at: T0 + 40 * DAY + i * 1000, h4: -5 }));
  const study = makeStudy([...hammer, ...base, ...filler], { updatedAt: T0 + 45 * DAY });
  updateSetupStudy(study, {}, T0 + 45 * DAY);
  assert.ok(study.rollups.rows > 0);
  assert.ok(study.rollups.confirmations["pattern:hammer:5m"]?.laterN >= 1);
  const summary = setupStudySummary(study);
  const entry = summary.evidence["pattern:hammer:5m"];
  assert.equal(entry.confirmed, true);
  assert.equal(entry.confirmation.samples, 30);
  assert.equal(entry.confirmation.discoverySamples, 30);
  assert.ok(entry.rollupCells > 0);
});

test("late peilingen tellen apart en niet mee in het hoofdbeeld", () => {
  const rows = Array.from({ length: 30 }, (_, i) => makeRow({ symbol: `T${i % 6}`, at: T0 + i * 4 * HOUR, h4: 1,
    quoteDelays: i === 0 ? { h4: 2 * HOUR } : { h4: 60_000 } }));
  const cell = metricFor(rows, 4, T0 + 12 * DAY);
  assert.equal(cell.count, 29);
  assert.equal(cell.lateCount, 1);
  assert.equal(cell.late.count, 1);
  assert.equal(cell.late.averageNetPercent, 1);
  assert.equal(cell.coveragePct, 96.7);
  assert.equal(cell.measuredCoveragePct, 100);

  const signal = { closedAt: T0, setups: ["breakout"], patterns: ["hammer"], primaryFrame: "5m", volumeRatio: 2 };
  const marketAt = (at, bid, ask) => ({ health: { entryReady: true, scanMode: "market" },
    quotes: { AAA: { at, bid, ask } }, candidates: [{ symbol: "AAA", liquid: true, quote: { at, bid, ask }, setupStudy: signal }] });
  const study = updateSetupStudy(null, marketAt(T0, 99.99, 100), T0);
  const lateAt = T0 + 6 * HOUR;
  updateSetupStudy(study, { quotes: { AAA: { at: lateAt, bid: 103, ask: 104 } } }, lateAt);
  assert.equal(study.observations[0].quoteDelays.h4, 2 * HOUR);
  const summary = setupStudySummary(study);
  assert.equal(summary.patterns.hammer[4].count, 0);
  assert.equal(summary.patterns.hammer[4].lateCount, 1);
  assert.ok(summary.patterns.hammer[4].late.averageNetPercent > 0);
});

test("de bewijskaart kiest de sterkste toepasselijke groep en toont alternatieven", () => {
  const base = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `B${i % 8}`, at: T0 + i * 4 * HOUR, h4: 0 }));
  const hammer = Array.from({ length: 3 }, (_, i) => makeRow({ symbol: `H${i}`, at: T0 + i * 4 * HOUR,
    patterns: ["hammer"], h4: 1 }));
  const breakout = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `X${i % 8}`, at: T0 + i * 4 * HOUR,
    setups: ["breakout"], h4: 1 }));
  const summary = setupStudySummary(makeStudy([...base, ...hammer, ...breakout], { updatedAt: T0 + 12 * DAY }));
  const card = evidenceCardForItem({ symbol: "X0", patterns: ["hammer"], setups: ["breakout"], primaryFrame: "5m" }, summary);
  assert.equal(card.tagId, "setup:breakout:5m");
  assert.equal(card.status, "promising");
  assert.ok(card.alternatives.some((row) => row.tagId === "pattern:hammer:5m" && row.status === "insufficient"));
});

test("de basislijn vergelijkt met dezelfde munt en dag zonder de groep zelf", () => {
  const hammer = Array.from({ length: 4 }, (_, i) => makeRow({ symbol: "M1", at: T0 + i * 1000,
    patterns: ["hammer"], h4: 1 }));
  const sameCoinDay = Array.from({ length: 4 }, (_, i) => makeRow({ symbol: "M1", at: T0 + (10 + i) * 1000, h4: 0 }));
  const others = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `O${i % 8}`, at: T0 + i * 4 * HOUR, h4: 2 }));
  const summary = setupStudySummary(makeStudy([...hammer, ...sameCoinDay, ...others], { updatedAt: T0 + 5 * HOUR }));
  const cell = summary.evidence["pattern:hammer:5m"].horizons[4];
  assert.ok(Math.abs(cell.baselinePct) < 1e-9);
  assert.equal(cell.matchedCoinDayPct, 100);
  assert.match(summary.evidence["pattern:hammer:5m"].baselineBasis, /munt\+dag/);
});

test("de onzekerheidsband corrigeert voor herhaling binnen dezelfde munt en dag", () => {
  const rows = Array.from({ length: 60 }, (_, i) => makeRow({ symbol: `C${i % 6}`, at: T0 + i * 1000,
    h4: ["C0", "C1", "C2"].includes(`C${i % 6}`) ? 0 : 2 }));
  const cell = metricFor(rows, 4, T0 + 5 * HOUR);
  assert.equal(cell.count, 60);
  assert.equal(cell.clusterCount, 6);
  assert.ok(cell.standardErrorPct > 0, "de band gebruikt spreiding tussen clusters");
  assert.ok(cell.effectiveSamples < cell.count);
  assert.ok(cell.lowPct > 0 && cell.highPct > cell.lowPct);
});

test("kosten 0,5%, 1% en 2% en het omslagpunt staan naast het netto resultaat", () => {
  const hammer = Array.from({ length: 30 }, (_, i) => makeRow({ symbol: `K${i % 6}`, at: T0 + i * 4 * HOUR,
    patterns: ["hammer"], h4: 0.2, gross: { h4: 1.2 } }));
  const base = Array.from({ length: 30 }, (_, i) => makeRow({ symbol: `L${i % 6}`, at: T0 + i * 4 * HOUR, h4: 0.5 }));
  const summary = setupStudySummary(makeStudy([...hammer, ...base], { updatedAt: T0 + 12 * DAY }));
  const entry = summary.evidence["pattern:hammer:5m"];
  assert.equal(entry.horizons[4].grossAveragePct, 1.2);
  const cost = entry.horizons[4].costSensitivity;
  assert.equal(cost.breakEvenCostPct, 1.2);
  assert.deepEqual(cost.scenarios.map((row) => row.costPct), [0.5, 1, 2]);
  assert.equal(cost.scenarios[0].averageNetPct, 0.7);
  assert.equal(cost.scenarios[1].averageNetPct, 0.2);
  assert.equal(cost.scenarios[2].averageNetPct, -0.8);
  assert.equal(cost.scenarios[2].positiveLow, false);
  const direct = costSensitivityFor(metricFor(hammer, 4, T0 + 12 * DAY));
  assert.equal(direct.breakEvenCostPct, 1.2);
});

test("botpakketten zijn rolgericht, herleidbaar en hun latere uitkomst wordt per bewijsstatus gemeten", () => {
  const summary = setupStudySummary(evidenceStudy());
  const card = { tagId: "pattern:hammer:5m", label: "hamer 5m", status: "promising", statusLabel: "kansrijk bewijs",
    samples: 60, text: "hamer 5m: kansrijk bewijs" };
  const items = [
    { symbol: "AAA", volumeQuote: 100, change24h: 1, dataQuality: { status: "compleet" }, evidence: { ...card } },
    { symbol: "BBB", volumeQuote: 900, change24h: 9, dataQuality: { status: "datagat" }, evidence: { ...card } },
    { symbol: "CCC", volumeQuote: 50, change24h: 2, dataQuality: { status: "compleet" }, evidence: { ...card } }
  ];
  const packets = buildBotEvidencePackets(items, summary, { now: summary.asOf });
  assert.equal(packets.scout.focusSymbol, "AAA");
  assert.equal(packets.whale.focusSymbol, "BBB");
  assert.equal(packets.shill.focusSymbol, "BBB");
  assert.equal(packets.rug.focusSymbol, "BBB");
  assert.equal(packets.whale.support, true);
  assert.equal(packets.whale.noEvidence, false);
  assert.ok(packets.whale.packetId.startsWith("whale|"));
  assert.notEqual(packets.whale.criterion, packets.rug.criterion);

  const agents = [{ id: "scout", verdict: "KANS", status: "SCANNING", symbol: "AAA",
    evidencePacket: { packetId: "scout|pattern-rules-v2|1|pattern:hammer:5m", evidenceState: "promising" } }];
  const first = updateTrackRecord(null, { agents, now: T0,
    quotes: new Map([["AAA", { mid: 100, bid: 99.9, ask: 100.1 }]]) });
  assert.equal(first.trackRecord.pending[0].packetId, "scout|pattern-rules-v2|1|pattern:hammer:5m");
  assert.equal(first.trackRecord.pending[0].evidenceState, "promising");
  const second = updateTrackRecord(first.trackRecord, { agents: [], now: T0 + 4 * HOUR + 1000,
    quotes: new Map([["AAA", { mid: 102, bid: 101.9, ask: 102.1 }]]) });
  const resolved4h = second.resolved.find((row) => row.horizon === "4h");
  assert.equal(resolved4h.evidenceState, "promising");
  assert.equal(resolved4h.packetId, "scout|pattern-rules-v2|1|pattern:hammer:5m");
  const track = summarizeTrackRecord(second.trackRecord);
  const scout = track.bots.find((bot) => bot.agentId === "scout");
  const promising = scout.byEvidence.find((row) => row.state === "promising");
  assert.equal(promising.horizons["4h"].n, 1);
  assert.ok(promising.horizons["4h"].avgReturnPct > 0);
});

test("dashboard toont aandacht, herbeoordeling, besluitmoment en botinvoer-uitkomsten", () => {
  const first = setupStudySummary(evidenceStudy());
  const decisions = addPatternReviewDecision([], { groupId: "pattern:hammer:5m", label: "hamer 5m",
    version: PATTERN_VERSION, action: "continue", at: first.asOf,
    snapshot: { status: "promising", statusLabel: "kansrijk bewijs", samples: 60, coins: 8, days: 10, confirmed: true } });
  assert.equal(decisions[0].snapshot.status, "promising");
  const ready = { ...first, reviewDecisions: decisions };
  const readyHtml = patternStudyHtml(ready);
  assert.match(readyHtml, /data-pattern-snapshot=/);
  assert.match(readyHtml, /bij besluit: kansrijk bewijs/);

  const laterStudy = evidenceStudy({ hammerCount: 30, baseCount: 30 });
  laterStudy.reviewDecisions = decisions;
  const later = setupStudySummary(laterStudy);
  const attention = later.review.attention.items.find((row) => row.groupId === "pattern:hammer:5m" && row.kind === "reassess");
  assert.ok(attention);
  assert.match(attention.detail, /bevestiging verloren/);
  later.botInput = { note: "Alleen richtingbots met een vaste oproep.", bots: [{ id: "scout", name: "SCOUT",
    states: [{ state: "promising", n: 2, hitRate: 50, avgReturnPct: 0.4 }] }] };
  const laterHtml = patternStudyHtml(later);
  assert.match(laterHtml, /Aandacht/);
  assert.match(laterHtml, /bevestiging verloren/);
  assert.match(laterHtml, /Botinvoer en latere uitkomst/);
  assert.match(laterHtml, /SCOUT/);
});
