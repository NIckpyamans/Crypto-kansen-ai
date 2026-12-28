import test from "node:test";
import assert from "node:assert/strict";
import { buildCoinDossiers, buildDossierBriefs, mergeCoinDossiers, normalizeCoinDossiers, summarizeCoinDossiers, updateCoinDossierTracking } from "../lib/coin-dossiers.js";
import { summarizeOpsHealth } from "../lib/ops-health.js";
import { initialLedger } from "../lib/paper.js";
import { decodeStoredJson } from "../lib/store.js";
import { STATE_KEY, withCronFixture } from "./cron-harness.js";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const BAR = 300000;

function frame(overrides = {}) {
  return {
    available: true, count: 100, closedAt: NOW - 60000, close: 110, ema20: 105, ema50: 100,
    rsi: 58, volumeRatio: 1.8, support: 100, resistance: 109,
    bullish: true, breakout: true, retest: false, ...overrides
  };
}

function technical(overrides = {}) {
  return {
    available: true, aligned: true, structure: true, volumeConfirmed: true,
    fiveMinute: frame({ volumeRatio: 2.5 }), fifteenMinute: frame({ volumeRatio: 1.9 }),
    oneHour: frame(), fourHour: frame(), oneDay: frame(), ...overrides
  };
}

function flatFrame(overrides = {}) {
  return frame({ close: 90, ema20: 95, ema50: 100, rsi: 40, volumeRatio: 0.7, support: 85,
    resistance: 95, bullish: false, breakout: false, retest: false, ...overrides });
}

function candles(base = 100, lastClose = 101.2, lastVolume = 250) {
  return Array.from({ length: 25 }, (_, index) => {
    const timestamp = NOW - (25 - index) * BAR;
    if (index === 24) {
      return { timestamp, open: base + 0.6, high: lastClose + 0.3, low: base + 0.5,
        close: lastClose, volume: lastVolume };
    }
    return { timestamp, open: base, high: base + 0.1, low: base - 0.1, close: base, volume: 100 };
  });
}

function quote(symbol, bid, ask, at = NOW - 5000) {
  return { symbol, bid, ask, at, volumeQuote: 1500000, change24h: 3.1 };
}

function marketFixture() {
  const suiQuote = quote("SUI", 101.1, 101.2);
  const ethQuote = quote("ETH", 89.95, 90.05);
  const dotQuote = quote("DOT", 1, 1.001);
  return {
    tracked: {
      SUI: { technical: technical(), candles: candles(100, 101.2, 250), quote: suiQuote,
        setupStudy: { setups: ["trendFollowing", "breakout"], patterns: ["hammer"], volumeRatio: 2.2 } },
      ETH: { technical: technical({ available: true, aligned: false, structure: false, volumeConfirmed: false,
        fiveMinute: flatFrame(), fifteenMinute: flatFrame(), oneHour: flatFrame(), fourHour: flatFrame(), oneDay: flatFrame() }),
        candles: [], quote: ethQuote },
      DOT: { technical: { available: false, fiveMinute: { available: false, reason: "insufficient_candles" },
        fifteenMinute: { available: false, reason: "insufficient_candles" }, oneHour: { available: false, reason: "insufficient_candles" },
        fourHour: { available: false, reason: "insufficient_candles" }, oneDay: { available: false, reason: "insufficient_candles" } },
        candles: [], quote: dotQuote }
    },
    candidatePool: [{
      symbol: "SUI", rank: 1, score: 91, confirmed: true, status: "confirmed-watch", verticalMove: false,
      quote: suiQuote, plan: { entryPrice: 101.2, stopPrice: 100.29, targetPrice: 106.26, allocation: 5, valid: true }
    }],
    universeMarkets: [
      { symbol: "SUI", price: 101.15, bid: 101.1, ask: 101.2, timestamp: NOW - 5000, change24h: 3.1, spreadPct: 0.1, volumeQuote: 1500000 },
      { symbol: "ETH", price: 90, bid: 89.95, ask: 90.05, timestamp: NOW - 5000, change24h: -1.2, spreadPct: 0.11, volumeQuote: 2200000 },
      { symbol: "DOT", price: 1.0005, bid: 1, ask: 1.001, timestamp: NOW - 5000, change24h: 0.4, spreadPct: 0.1, volumeQuote: 400000 }
    ],
    quotes: new Map([["SUI", suiQuote], ["ETH", ethQuote], ["DOT", dotQuote]])
  };
}

test("SNIPER builds a candle dossier for every watched coin with what the candles do and what is still needed", () => {
  const dossiers = buildCoinDossiers({ market: marketFixture(), now: NOW, source: "scan" });
  assert.equal(dossiers.version, 1);
  assert.equal(dossiers.source, "scan");
  assert.deepEqual(Object.keys(dossiers.items).sort(), ["DOT", "ETH", "SUI"]);

  const sui = dossiers.items.SUI;
  assert.deepEqual(Object.keys(sui.frames), ["5m", "15m", "1u", "4u", "1d"]);
  assert.equal(sui.frames["5m"].available, true);
  assert.equal(sui.frames["5m"].trend, "opwaarts");
  assert.equal(sui.frames["5m"].breakout, true);
  assert.equal(sui.frames["5m"].rsi, 58);
  assert.match(sui.readout, /5m: opwaarts/);
  assert.match(sui.readout, /1d: opwaarts/);
  assert.deepEqual(sui.setups, ["trendFollowing", "breakout"]);
  assert.deepEqual(sui.patterns, ["hammer"]);
  assert.match(sui.readout, /patronen: trendvolgend, uitbraak, hamer/);
  assert.equal(sui.checks.aligned, true);
  assert.equal(sui.verdict, "klaar");
  assert.deepEqual(sui.needed, []);
  assert.equal(sui.entryRule.action, "allow");
  assert.equal(sui.entryRule.reason, "volume-breakout");
  assert.equal(sui.plan.source, "paperbot-kandidaat");
  assert.equal(sui.paperbot.confirmed, true);

  const eth = dossiers.items.ETH;
  assert.equal(eth.verdict, "wacht");
  assert.ok(eth.needed.some((text) => text.includes("5m-trend")));
  assert.ok(eth.needed.some((text) => text.includes("1u boven EMA20")));
  assert.ok(eth.needed.some((text) => text.includes("1d boven EMA20")));
  assert.ok(eth.needed.some((text) => text.includes("uitbraak of terugtest")));
  assert.ok(eth.needed.some((text) => text.includes("volume minstens 1,5×")));
  assert.equal(eth.plan.source, "indicatief");

  const dot = dossiers.items.DOT;
  assert.equal(dot.verdict, "geen-data");
  assert.ok(dot.needed.some((text) => text.includes("kaarsen compleet")));
  assert.equal(dot.frames["5m"].available, false);
});

test("the dossier briefing goes to all ten bots and summary sorting puts ready coins first", () => {
  const dossiers = buildCoinDossiers({ market: marketFixture(), now: NOW });
  const summary = summarizeCoinDossiers(dossiers, { now: NOW + 60000 });
  assert.equal(summary.count, 3);
  assert.equal(summary.freshCount, 3);
  assert.equal(summary.staleCount, 0);
  assert.equal(summary.verdicts.klaar, 1);
  assert.equal(summary.verdicts.wacht, 1);
  assert.equal(summary.verdicts["geen-data"], 1);
  assert.deepEqual(summary.items.map((item) => item.symbol), ["SUI", "ETH", "DOT"]);
  const keys = Object.keys(summary.botBriefs).sort();
  assert.deepEqual(keys, ["chief", "exit", "journal", "risk", "rug", "scout", "shill", "signal", "sniper", "whale"]);
  for (const key of keys) {
    assert.ok(summary.botBriefs[key].startsWith(key.toUpperCase()), `${key} brief has its bot name`);
    assert.ok(summary.botBriefs[key].length > 20);
  }
  assert.match(summary.botBriefs.sniper, /SUI/);
  assert.match(summary.botBriefs.sniper, /trendvolgend: SUI/);
  assert.match(summary.botBriefs.sniper, /Papierbot klaar: SUI/);
  assert.match(summary.botBriefs.scout, /SUI/);
  assert.match(summary.botBriefs.signal, /uitbraak: SUI/);
  assert.match(summary.botBriefs.signal, /hamer: SUI/);
  assert.match(summary.botBriefs.chief, /boven EMA20 op 1d/);
  assert.match(summary.note, /Alleen observatie/);
  const stale = summarizeCoinDossiers(dossiers, { now: NOW + 20 * 60000 });
  assert.equal(stale.freshCount, 0);
  assert.equal(stale.staleCount, 3);
});

test("empty dossiers stay explicit and normalising and merging keep the latest compact set", () => {
  const empty = summarizeCoinDossiers(null, { now: NOW });
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.items, []);
  assert.match(empty.botBriefs.sniper, /nog geen muntdossiers/);
  assert.deepEqual(buildDossierBriefs([]).sniper, empty.botBriefs.sniper);

  const first = buildCoinDossiers({ market: marketFixture(), now: NOW });
  const second = buildCoinDossiers({
    market: { tracked: { SUI: { technical: technical({ fiveMinute: flatFrame({ close: 110, ema20: 105, ema50: 100, bullish: false, rsi: 75, breakout: false }) }), candles: [], quote: quote("SUI", 101.1, 101.2) } },
      quotes: new Map([["SUI", quote("SUI", 101.1, 101.2)]]) }, now: NOW + 60000, source: "desk"
  });
  const merged = mergeCoinDossiers(first, second);
  assert.deepEqual(Object.keys(merged.items).sort(), ["DOT", "ETH", "SUI"]);
  assert.equal(merged.updatedAt, NOW + 60000);
  assert.equal(merged.items.SUI.frames["5m"].trend, "boven EMA20/50");
  assert.ok(merged.items.ETH, "older coins stay in the set when a single coin is refreshed");
  const normalized = normalizeCoinDossiers({ items: { "b@d": { verdict: "klaar" }, "sui-eur": { symbol: "sui", verdict: "klaar", needed: "x", setups: ["breakout", "onbekend"], patterns: ["hammer", "onbekend"] } } });
  assert.deepEqual(Object.keys(normalized.items), ["SUI"]);
  assert.equal(normalized.items.SUI.verdict, "geen-data");
  assert.deepEqual(normalized.items.SUI.needed, []);
  assert.deepEqual(normalized.items.SUI.setups, ["breakout"]);
  assert.deepEqual(normalized.items.SUI.patterns, ["hammer"]);
  assert.equal(normalized.count, 1);
});

test("each dossier shows measurable conditions, market context, data quality and tracked outcomes", () => {
  const market = marketFixture();
  market.regime = "risk-on";
  market.universeMarkets.push({ symbol: "BTC", price: 42000, bid: 41999, ask: 42001, timestamp: NOW - 5000, change24h: 1.1, spreadPct: 0.05, volumeQuote: 9000000 });
  const dossiers = buildCoinDossiers({ market, now: NOW, source: "scan" });
  const eth = dossiers.items.ETH;
  const trend = eth.conditions.find((row) => row.key === "5m-trend");
  assert.equal(trend.met, false);
  assert.ok(trend.current.includes("RSI"));
  assert.ok(trend.target.includes("EMA20"));
  assert.ok(trend.distance.length > 0);
  const volume = eth.conditions.find((row) => row.key === "volume");
  assert.match(volume.target, /1,50×/);
  const spread = eth.conditions.find((row) => row.key === "spread");
  assert.equal(spread.met, true);
  assert.match(spread.target, /0,30%/);
  assert.equal(eth.marketContext.regime, "risk-on");
  assert.equal(eth.marketContext.btcChange24h, 1.1);
  assert.equal(eth.marketContext.relativeStrengthPct, -2.3);
  assert.equal(eth.marketContext.liquidity, "hoog");
  assert.equal(eth.dataQuality.status, "compleet");
  const dot = dossiers.items.DOT;
  assert.equal(dot.dataQuality.status, "geen-data");
  assert.equal(dot.dataQuality.lastGoodAt, null);
  assert.equal(dot.marketContext.relativeStrengthPct, -0.7);
  assert.ok(dot.dataQuality.missingFrames.length === 5);
  assert.match(dot.dataQuality.reasons.join(" "), /insufficient_candles/);
  assert.equal(dot.conditions.find((row) => row.key === "candles").met, false);
});

test("dossier history, outcomes after 1u/4u/24u and the paperbot decision are linked per coin", () => {
  const first = buildCoinDossiers({ market: marketFixture(), now: NOW, source: "scan" });
  const tracked1 = updateCoinDossierTracking(null, first, { events: [], now: NOW });
  assert.equal(tracked1.items.SUI.history.since, NOW);
  assert.equal(tracked1.items.ETH.history.changes.length, 0);
  assert.equal(tracked1.items.ETH.outcomes.summary.avg1u, null, "an unmeasured horizon stays empty, not zero");
  assert.equal(tracked1.items.DOT.dataQuality.lastGoodAt, null, "a missing last good time stays empty");
  const moved = buildCoinDossiers({ market: marketFixture(), now: NOW + 3600000, source: "scan" });
  moved.items.ETH.verdict = "klaar";
  moved.items.ETH.verdictLabel = "klaar";
  moved.items.ETH.conditions.find((row) => row.key === "5m-trend").met = true;
  const tracked2 = updateCoinDossierTracking(tracked1, moved, {
    events: [{ type: "opened", at: NOW + 600000, symbol: "ETH", price: 90 }], now: NOW + 3600000
  });
  const eth = tracked2.items.ETH;
  assert.equal(eth.paperbotLink.decision, "opened");
  assert.equal(eth.paperbotLink.at, NOW + 600000);
  assert.ok(eth.history.changes.some((row) => row.from === "wacht" && row.to === "klaar"));
  assert.ok(eth.history.conditionChanges.some((row) => row.met === true));
  assert.equal(eth.outcomes.summary.measured, 1);
  assert.ok(Number.isFinite(eth.outcomes.summary.avg1u));
  assert.ok(eth.outcomes.summary.n >= 2, "a status change starts a new outcome period");
  assert.equal(tracked2.items.DOT.lastGood, null);
  assert.ok(Number.isFinite(tracked2.items.SUI.lastGood.at));
});

test("dossier size and age are guarded in ops health", () => {
  const dossiers = buildCoinDossiers({ market: marketFixture(), now: NOW, source: "scan" });
  const fresh = summarizeOpsHealth({ ledger: { coinDossiers: dossiers }, now: NOW + 60000 });
  assert.equal(fresh.dossiers.status, "ok");
  assert.equal(fresh.dossiers.count, 3);
  const stale = summarizeOpsHealth({ ledger: { coinDossiers: dossiers }, now: NOW + 40 * 60000 });
  assert.equal(stale.dossiers.status, "stale");
  assert.match(stale.warnings.join(" "), /Muntdossiers/);
  const huge = { ...dossiers, padding: "x".repeat(200000) };
  const large = summarizeOpsHealth({ ledger: { coinDossiers: huge }, now: NOW + 60000 });
  assert.equal(large.dossiers.status, "warning");
  assert.equal(large.ok, false);
});

test("the cron scan stores the coin dossiers in the paper register", async () => {
  const db = new Map([[STATE_KEY, JSON.stringify({ ...initialLedger(), startedAt: Date.now() - 3600000 })]]);
  await withCronFixture({ db }, async ({ run }) => {
    const { code, body } = await run();
    assert.equal(code, 200);
    assert.equal(body.mode, "paper");
    const cold = {};
    for (const [key, value] of db) {
      if (key === STATE_KEY + ':cold' || key.startsWith(STATE_KEY + ':cold:')) Object.assign(cold, decodeStoredJson(value));
    }
    const saved = { ...decodeStoredJson(db.get(STATE_KEY)), ...cold };
    assert.equal(saved.coinDossiers.version, 1);
    assert.ok(saved.coinDossiers.items.BTC, "BTC dossier is saved even without complete candles");
    assert.equal(saved.coinDossiers.items.BTC.verdict, "geen-data");
    assert.ok(saved.coinDossiers.items.BTC.history.since, "tracking is applied during the scan");
    assert.ok(Array.isArray(saved.coinDossiers.items.BTC.conditions));
  });
});
