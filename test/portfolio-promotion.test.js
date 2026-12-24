import test from "node:test";
import assert from "node:assert/strict";
import { buildPortfolioRisk, correlationGroup, CORRELATION_GROUPS } from "../lib/portfolio-risk.js";
import { buildTrialPromotion, evaluateTrialCandidate, PROMOTION_MIN_TRADES } from "../lib/trial-promotion.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const quotes = new Map([
  ["BTC", { bid: 42000, ask: 42050 }],
  ["ETH", { bid: 2000, ask: 2005 }],
  ["SOL", { bid: 100, ask: 100.4 }]
]);

test("correlation groups map the major coins and unknown coins safely", () => {
  assert.equal(correlationGroup("btc"), "btc");
  assert.equal(correlationGroup("SOL"), "l1");
  assert.equal(correlationGroup("LINK"), "defi");
  assert.equal(correlationGroup("XYZ"), "other");
  assert.ok(CORRELATION_GROUPS.l1.includes("SOL"));
});

test("portfolio risk computes paper stop loss, group exposure and budget room", () => {
  const risk = buildPortfolioRisk({
    portfolio: { equity: 50, initialCash: 50, position: { symbol: "BTC", entry: 40000, stop: 39640, units: 0.00125, allocation: 50, mark: 42000 } },
    ledger: { live: { day: { day: "2026-12-22", baseEur: 50 }, trades: [{ pnlEur: -0.5, at: NOW - 60000, day: "2026-12-22" }] } },
    quotes, now: NOW
  });
  assert.equal(risk.readOnly, true);
  assert.equal(risk.orderPlaced, false);
  assert.equal(risk.positionCount, 1);
  assert.equal(risk.positions[0].source, "paper");
  assert.ok(risk.positions[0].stopLossEur > 0 && risk.positions[0].stopLossEur < 1);
  assert.equal(risk.totalExposureEur, 50);
  assert.equal(risk.exposureByGroup[0].group, "btc");
  assert.equal(risk.exposureByGroup[0].sharePct, 100);
  assert.ok(risk.warnings.some((line) => line.includes("Concentratie")));
  assert.equal(risk.riskBudget.day.limitEur, 5);
  assert.ok(risk.riskBudget.day.remainingEur > 4.4 && risk.riskBudget.day.remainingEur < 4.6);
  assert.ok(risk.riskBudget.day.usedPct > 9 && risk.riskBudget.day.usedPct < 11);
});

test("paper and live positions in the same group trigger concentration and overlimit", () => {
  const risk = buildPortfolioRisk({
    portfolio: { equity: 50, position: { symbol: "ETH", entry: 1900, stop: 1800, units: 0.02, allocation: 38, mark: 2000 } },
    trading: { position: { symbol: "ETH", entry: 1950, stop: 1930, units: 0.005, spentEur: 10 }, caps: { maxExposurePct: 1, riskPerTradePct: 0.02 } },
    ledger: { live: { total: { baseEur: 50 }, trades: [] } },
    quotes, now: NOW
  });
  assert.equal(risk.positionCount, 2);
  const eth = risk.exposureByGroup.find((row) => row.group === "eth");
  assert.deepEqual(eth.symbols, ["ETH"]);
  assert.equal(eth.exposureEur, 48);
  assert.equal(eth.limitEur, 25);
  assert.equal(eth.overLimit, true);
  assert.ok(risk.warnings.some((line) => line.includes("boven de vaste groepsgrens")));
  assert.ok(risk.warnings.some((line) => line.includes("risicobudget per trade")));
});

test("loss trades reduce the day budget and a paused book is reported", () => {
  const risk = buildPortfolioRisk({
    portfolio: { equity: 50, position: null },
    ledger: { live: { day: { day: "2026-12-22", baseEur: 50 }, pauseUntil: NOW + 3600000,
      trades: [{ pnlEur: -4.5, at: NOW - 30000, day: "2026-12-22" }] } },
    quotes, now: NOW
  });
  assert.equal(risk.riskBudget.day.remainingEur, 0.5);
  assert.equal(risk.riskBudget.paused, true);
  assert.ok(risk.warnings.some((line) => line.includes("Herstelpauze")));
  assert.equal(risk.summary, "Geen open posities; geen open risico.");
});

test("empty portfolio and a live position without stop stay safe", () => {
  const empty = buildPortfolioRisk({ portfolio: null, ledger: null, quotes, now: NOW });
  assert.equal(empty.positionCount, 0);
  assert.equal(empty.totalStopLossEur, 0);
  assert.equal(empty.readOnly, true);
  const missingStop = buildPortfolioRisk({
    portfolio: null,
    trading: { position: { symbol: "SOL", units: 0.1, entry: 100, spentEur: 10 } },
    ledger: { live: { trades: [] } }, quotes, now: NOW
  });
  assert.ok(missingStop.warnings.some((line) => line.includes("geen geldige stop")));
});

const goodTrades = Array.from({ length: 30 }, (_, i) => ({ net: i % 3 === 0 ? -0.1 : 0.4, netStressFee: 0.2, regime: "risk-on" }));
const goodRow = (overrides = {}) => ({
  id: "control", name: "Zelfde als paperbot", tradesCount: 30, netPnl: 3.1, roiPct: 6.2, drawdownPct: 4.5,
  evaluation: { n: 30, mean: 0.25, lower: 0.11, upper: 0.39, verdict: "beter" },
  regimes: { "risk-on": { n: 10, wins: 8, net: 3.2 }, neutral: { n: 2, wins: 1, net: -0.1 } },
  ...overrides
});

test("trial promotion marks a proven variant as candidate without automatic changes", () => {
  const promoted = evaluateTrialCandidate(goodRow(), { raw: { trades: goodTrades }, now: NOW });
  assert.equal(promoted.verdict, "promoot_kandidaat");
  assert.equal(promoted.stressNetPnl, 6);
  assert.ok(promoted.criteria.every((criterion) => criterion.status !== "fail"));
  const result = buildTrialPromotion({ shadowPortfolios: { items: [goodRow()] }, shadowRaw: { items: { control: { trades: goodTrades } } }, now: NOW });
  assert.equal(result.readOnly, true);
  assert.equal(result.orderPlaced, false);
  assert.equal(result.autoChange, false);
  assert.equal(result.counts.promote, 1);
  assert.equal(result.items[0].verdict, "promoot_kandidaat");
});

test("too few trades needs more data and negative edges or drawdown stop a variant", () => {
  const few = evaluateTrialCandidate(goodRow({ tradesCount: PROMOTION_MIN_TRADES - 1, evaluation: { n: 29, lower: 0.05, upper: 0.3 } }), { now: NOW });
  assert.equal(few.verdict, "meer_meten");
  const negative = evaluateTrialCandidate(goodRow({ evaluation: { n: 30, lower: -0.2, upper: -0.02, verdict: "slechter" } }), { raw: { trades: goodTrades }, now: NOW });
  assert.equal(negative.verdict, "stop");
  const drawdown = evaluateTrialCandidate(goodRow({ drawdownPct: 21 }), { raw: { trades: goodTrades }, now: NOW });
  assert.equal(drawdown.verdict, "stop");
  const stress = evaluateTrialCandidate(goodRow(), { raw: { trades: goodTrades.map((trade) => ({ ...trade, netStressFee: -0.1 })) }, now: NOW });
  assert.equal(stress.verdict, "stop");
});

test("two negative regimes block promotion and experimental trials are included", () => {
  const regimes = { "risk-on": { n: 4, wins: 1, net: -1.2 }, "risk-off": { n: 5, wins: 1, net: -0.8 }, neutral: { n: 3, wins: 3, net: 1.1 } };
  const blocked = evaluateTrialCandidate(goodRow({ regimes }), { raw: { trades: goodTrades }, now: NOW });
  assert.equal(blocked.verdict, "meer_meten");
  assert.ok(blocked.reasons.some((reason) => reason.includes("2 regimes")));
  const result = buildTrialPromotion({
    shadowPortfolios: { items: [goodRow()] }, shadowRaw: { items: { control: { trades: goodTrades } } },
    experimentalTrials: [{ id: "limit-order", name: "Limietorder in koopzone", tradesCount: 30, netPnl: 1, roiPct: 2, drawdownPct: 3,
      evaluation: { n: 30, mean: 0.35, lower: 0.02, upper: 0.2, verdict: "beter" }, trades: goodTrades }], now: NOW
  });
  assert.equal(result.items.length, 2);
  assert.ok(result.items.some((item) => item.id === "limit-order" && item.verdict === "promoot_kandidaat"));
});

test("a variant must beat the paperbot average before promotion", () => {
  const weak = evaluateTrialCandidate(goodRow({ id: "variant", name: "Zwakker", evaluation: { n: 30, mean: 0.2, lower: 0.05, upper: 0.35, verdict: "beter" } }),
    { raw: { trades: goodTrades }, baseline: { evaluation: { mean: 0.25 } }, now: NOW });
  assert.equal(weak.verdict, "meer_meten");
  assert.ok(weak.criteria.some((criterion) => criterion.key === "baseline" && criterion.status === "fail"));
  assert.ok(weak.reasons.some((reason) => reason.includes("paperbot")));
});
