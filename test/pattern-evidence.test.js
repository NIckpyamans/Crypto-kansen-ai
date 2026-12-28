import test from "node:test";
import assert from "node:assert/strict";
import { setupStudySummary, updateSetupStudy, PATTERN_VERSION } from "../lib/setup-study.js";
import { MIN_PATTERN_SAMPLES, attachEvidence, metricFor, summarizeShadow } from "../lib/pattern-evidence.js";
import { buildCoinDossiers, summarizeCoinDossiers, buildDossierBriefs } from "../lib/coin-dossiers.js";
import { evaluateAgents } from "../lib/agents.js";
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
const evidenceStudy = ({ hammerCount = 30, baseCount = 30 } = {}) => {
  const hammer = Array.from({ length: hammerCount }, (_, i) => makeRow({ symbol: `H${i}`, at: T0 + i * 1000,
    patterns: ["hammer"], h4: 1 }));
  const base = Array.from({ length: baseCount }, (_, i) => makeRow({ symbol: `B${i}`, at: T0 + i * 1000, h4: 0 }));
  return makeStudy([...hammer, ...base]);
};

test("patroonbewijs telt pas vanaf 30 metingen en 60% dekking, met 95%-band en basislijn", () => {
  const summary = setupStudySummary(evidenceStudy());
  const entry = summary.evidence["pattern:hammer:5m"];
  assert.ok(entry);
  assert.equal(entry.samples, 30);
  assert.equal(entry.coveragePct, 100);
  assert.equal(entry.status, "promising");
  assert.equal(entry.net4hPct, 1);
  assert.equal(entry.horizons[4].baselinePct, 0.5);
  assert.equal(entry.edgePct, 0.5);
  assert.ok(entry.horizons[4].lowPct > 0);
  assert.ok(entry.horizons[4].highPct >= entry.horizons[4].lowPct);
  assert.equal(summary.review.readyCount >= 1, true);
  assert.ok(summary.review.readyGroups.some((row) => row.id === "pattern:hammer:5m" && row.samples === 30));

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
  const SCAN = T0 + 6 * HOUR;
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
    ...Array.from({ length: 6 }, () => ({ official: "GEEN", shadow: "KOOP", s4: 1 }))
  ];
  const better = summarizeShadow(synthetic, SCAN);
  assert.equal(better.status, "schaduw beter");
  assert.equal(better.resolved4h, 12);
  assert.equal(better.deltaPct, 0.5);
  assert.equal(better.shadowAdded.averageNet4hPct, 1);
});

test("dossiers krijgen een bewijskaart en elke bot een korte bewijsregel met x/30 bij te weinig data", () => {
  const full = setupStudySummary(evidenceStudy());
  const partial = setupStudySummary(evidenceStudy({ hammerCount: 1, baseCount: 1 }));
  const signal = { closedAt: T0, primaryFrame: "5m", setups: ["breakout"], patterns: ["hammer"],
    frames: { "5m": { setups: ["breakout"], patterns: ["hammer"], volumeRatio: 2 } }, confluence: [], fallback: null };
  const quote = { at: T0, bid: 99, ask: 100 };
  const market = { regime: "risk-on", quotes: { ETH: quote },
    tracked: { ETH: { setupStudy: signal, quote, technical: { fiveMinute: { available: false } } } },
    universeMarkets: [{ symbol: "ETH", price: 99.5, change24h: 1, spreadPct: 0.05, volumeQuote: 1500000 }],
    candidatePool: [] };
  const dossiers = buildCoinDossiers({ market, now: T0, source: "scan", patternStudy: full });
  assert.equal(dossiers.items.ETH.evidence.status, "promising");
  assert.equal(dossiers.items.ETH.evidence.samples, 30);
  const summary = summarizeCoinDossiers(dossiers, { now: T0, patternStudy: full });
  assert.equal(summary.items[0].evidence.status, "promising");
  assert.equal(summary.evidence.promising.includes("ETH"), true);
  for (const key of Object.keys(summary.botBriefs)) {
    assert.match(summary.botBriefs[key], /Patroonbewijs:/, `${key} mist patroonbewijs`);
  }
  assert.match(summary.botBriefs.scout, /kansrijk bewijs/);
  assert.match(summary.botBriefs.sniper, /ETH hamer 5m: kansrijk bewijs \(30×, 4u \+1,00%\)/);

  const weakDossiers = buildCoinDossiers({ market, now: T0, source: "scan", patternStudy: partial });
  const weakSummary = summarizeCoinDossiers(weakDossiers, { now: T0, patternStudy: partial });
  assert.equal(weakDossiers.items.ETH.evidence.status, "insufficient");
  assert.match(weakSummary.botBriefs.scout, /nog geen bewijs \(1\/30\)/);
  assert.match(weakSummary.botBriefs.risk, /geen negatief bewijs/);
  assert.match(buildDossierBriefs(weakDossiers.items ? Object.values(weakDossiers.items) : [], partial).signal, /nog geen bewijs \(1\/30\)/);
});

test("bots gebruiken de bewijskaart en laten officiële paperbotregels ongemoeid", () => {
  const study = setupStudySummary(evidenceStudy());
  const signal = { closedAt: T0, primaryFrame: "5m", setups: ["breakout"], patterns: ["hammer"],
    frames: { "5m": { setups: ["breakout"], patterns: ["hammer"], volumeRatio: 2 } }, confluence: [], fallback: null };
  const quote = { at: T0, bid: 99, ask: 100 };
  const dossiers = buildCoinDossiers({ market: { regime: "risk-on", quotes: { ETH: quote },
    tracked: { ETH: { setupStudy: signal, quote, technical: { fiveMinute: { available: false } } } },
    universeMarkets: [{ symbol: "ETH", price: 99.5, change24h: 1, spreadPct: 0.05, volumeQuote: 1500000 }],
    candidatePool: [] }, now: T0, source: "scan", patternStudy: study });
  const coinDossiers = summarizeCoinDossiers(dossiers, { now: T0, patternStudy: study });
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
  assert.match(finding.value, /30×/);
  assert.equal(finding.tone, "positive");
  const patternFinding = sniper.findings.find((row) => row.key === "patronen");
  assert.match(patternFinding.value, /kansrijk bewijs/);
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
