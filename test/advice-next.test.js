import test from "node:test";
import assert from "node:assert/strict";
import { buildTradePlanner } from "../lib/trade-planner.js";
import { normalizeAdvicePassports, summarizeAdvicePassports, updateAdvicePassports } from "../lib/advice-passport.js";
import { summarizeAdviceRegime } from "../lib/advice-regime.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const book = { bids: [[99.9, 50], [99.5, 100]], asks: [[100, 50], [100.2, 100]] };
const quote = { symbol: "BTC", bid: 99.9, ask: 100, mid: 99.95, price: 100 };
const portfolio = { cash: 50, equity: 50, initialCash: 50, position: null };

function buyRow(overrides = {}) {
  return {
    side: "buy", advice: "KOOP", symbol: "BTC", price: 99.9, score: 72, confidence: 70,
    levels: { entry: 100, stop: 99, target: 105, source: "paperbot-koopzone" },
    blocker: null, reason: "Setup bevestigd.", ...overrides
  };
}

function adviceWith(rows, sellRows = [], inputs = []) {
  return { advisor: { verdict: rows[0]?.advice || "WACHT", symbol: rows[0]?.symbol || "BTC", score: rows[0]?.score || 50 },
    buyAdvices: rows, sellAdvices: sellRows, inputs };
}

test("trade planner makes a risk-checked buy plan from the order book", () => {
  const plan = buildTradePlanner({ advice: adviceWith([buyRow()]), portfolio, quote, orderBook: book, now: NOW });
  assert.equal(plan.readOnly, true);
  assert.equal(plan.orderPlaced, false);
  assert.equal(plan.items.length, 1);
  const item = plan.items[0];
  assert.equal(item.planStatus, "ok");
  assert.equal(item.amountEur, 50);
  assert.ok(item.units > 0.49 && item.units < 0.5);
  assert.ok(item.averageFillPrice >= 100 && item.averageFillPrice < 100.01);
  assert.ok(item.stopLossEur > 0 && item.stopLossEur <= 1 + 1e-9, "stop loss stays inside the 2% risk budget");
  assert.ok(item.profitAtTargetEur > 1);
  assert.ok(item.slippagePct >= 0);
  assert.ok(item.breakEvenMovePct > 0);
  assert.ok(item.orderPreview.includes("Koop BTC/EUR"));
  assert.ok(item.checks.every((check) => typeof check.ok === "boolean"));
  assert.match(plan.note, /geen order/i);
});

test("trade planner flags missing book and blocked advice as attention", () => {
  const blocked = buyRow({ advice: "GEBLOKKEERD", blocker: { code: "risk-veto", label: "RISK blokkeert", detail: "Geen instap." } });
  const plan = buildTradePlanner({ advice: adviceWith([blocked]), portfolio, quote, orderBook: null, now: NOW });
  const item = plan.items[0];
  assert.equal(item.planStatus, "aandacht");
  assert.equal(item.fill.available, false);
  assert.equal(item.fill.usedFallback, true);
  assert.ok(item.checks.find((check) => check.code === "orderboek").ok === false);
  assert.ok(item.checks.find((check) => check.code === "blokkade").ok === false);
  assert.ok(item.warnings.some((line) => line.includes("RISK blokkeert")));
  assert.ok(plan.counts.attention >= 1);
});

test("trade planner creates a separate exit plan for an open paper position", () => {
  const sellRow = { side: "sell", advice: "VERKOOP", symbol: "BTC", price: 105, score: 95, confidence: 100,
    levels: { entry: 100, stop: 99, target: 105, source: "paperbot-positie" }, blocker: null };
  const open = { ...portfolio, cash: 0, equity: 52.5,
    position: { symbol: "BTC", entry: 100, stop: 99, target: 105, allocation: 50, units: 0.5, mark: 105, openPnl: 2.5 } };
  const plan = buildTradePlanner({ advice: adviceWith([], [sellRow]), portfolio: open, quote: { bid: 105, ask: 105.1 }, orderBook: book, now: NOW });
  assert.equal(plan.items.length, 1);
  const item = plan.items[0];
  assert.equal(item.side, "sell");
  assert.equal(item.planStatus, "ok");
  assert.equal(item.proceedsEur, 52.37);
  assert.ok(item.pnlEur > 2.3 && item.pnlEur < 2.4);
  assert.ok(item.orderPreview.includes("Verkoop BTC/EUR"));
});

test("advice passports only record a snapshot when the advice truly changes", () => {
  const inputs = [
    { id: "risk", name: "RISK", contribution: "steunt", stance: "support", status: "OK", verdict: "OK" },
    { id: "rug", name: "RUG", contribution: "wacht", stance: "wait", status: "OK", verdict: "SCHOON" }
  ];
  const first = updateAdvicePassports(null, { advice: adviceWith([buyRow()], [], inputs), agents: [],
    dataTrust: { status: "ok", score: 92 }, depthCost: { entrySlippagePct: 0.03, exitSlippagePct: 0.04, totalCostPct: 0.57, breakEvenMovePct: 0.57 },
    contextRegime: "risk-on", now: NOW });
  assert.equal(first.changed, true);
  assert.equal(first.snapshots, 1);
  const same = updateAdvicePassports(first.passports, { advice: adviceWith([buyRow()], [], inputs), agents: [],
    dataTrust: { status: "ok", score: 92 }, depthCost: { entrySlippagePct: 0.03, exitSlippagePct: 0.04, totalCostPct: 0.57, breakEvenMovePct: 0.57 },
    contextRegime: "risk-on", now: NOW + 60000 });
  assert.equal(same.changed, false);
  assert.equal(same.snapshots, 0);
  const changedRow = buyRow({ advice: "KOOPKANDIDAAT", score: 55, levels: { entry: 100, stop: 98, target: 105 } });
  const changed = updateAdvicePassports(same.passports, { advice: adviceWith([changedRow], [], inputs), agents: [],
    dataTrust: { status: "warn", score: 70 }, depthCost: { entrySlippagePct: 0.03, exitSlippagePct: 0.04, totalCostPct: 0.57 },
    contextRegime: "neutral", now: NOW + 120000 });
  assert.equal(changed.changed, true);
  assert.ok(changed.passports.items.length >= 2);
  const latest = changed.passports.items[changed.passports.items.length - 1];
  assert.ok(latest.changes.some((change) => change.field === "advice" && change.before === "KOOP" && change.after === "KOOPKANDIDAAT"));
  assert.ok(latest.changes.some((change) => change.field === "stop" && change.before === 99 && change.after === 98));
  assert.ok(latest.changes.some((change) => change.field === "regime"));
  const summary = summarizeAdvicePassports(changed.passports, { now: NOW + 180000 });
  assert.equal(summary.items.length, 1);
  assert.ok(summary.recentChanges.length >= 1);
  assert.equal(summary.items[0].advice, "KOOPKANDIDAAT");
  assert.ok(summary.items[0].botVotes.length === 2);
  assert.match(summary.note, /Alleen-lezen/i);
});

test("normalizeAdvicePassports rejects malformed snapshots and bounds the list", () => {
  const clean = normalizeAdvicePassports({ updatedAt: "x", items: [null, { symbol: "BTC" }, {
    symbol: "eth", side: "buy", at: NOW, advice: "KOOP", key: "ETH|buy", changes: "kapot"
  }] });
  assert.equal(clean.items.length, 1);
  assert.equal(clean.items[0].symbol, "ETH");
  assert.deepEqual(clean.items[0].changes, []);
  assert.equal(clean.updatedAt, null);
});

test("advice regime filters rows for the current regime and warns about small or negative samples", () => {
  const contextScoreboard = { rows: [
    { key: "advice|risk-on|KOOP", n: 6, hits: 4, hitRatePct: 66.7, avgNetPct: -0.4 },
    { key: "score|risk-on|hoog (65+)", n: 12, hits: 7, hitRatePct: 58.3, avgNetPct: 0.3 },
    { key: "regime|risk-off", n: 8, hits: 3, hitRatePct: 37.5, avgNetPct: -0.5 }
  ] };
  const regime = summarizeAdviceRegime({ contextScoreboard, advice: adviceWith([buyRow()]), regime: "risk-on", now: NOW });
  assert.equal(regime.currentRegime, "risk-on");
  assert.equal(regime.currentRegimeLabel, "Risk-on");
  assert.equal(regime.currentRows.length, 2);
  assert.ok(regime.currentRows.every((row) => row.regime === "risk-on"));
  assert.ok(regime.currentRows.some((row) => row.n === 6 && row.smallSample === true && Number.isFinite(row.lowPct) && Number.isFinite(row.highPct)));
  assert.ok(regime.currentRows.some((row) => row.n === 12 && row.smallSample === false));
  assert.equal(regime.otherRows.length, 1);
  assert.equal(regime.otherRows[0].regime, "risk-off");
  assert.ok(regime.warnings.some((line) => /Kleine steekproef/.test(line)));
  assert.ok(regime.warnings.some((line) => /gemiddeld -0.4% netto/.test(line)));
  assert.match(regime.summary, /Risk-on/);
  assert.match(regime.note, /geen bewijs/i);
});

test("advice regime handles an unknown current regime without data", () => {
  const regime = summarizeAdviceRegime({ contextScoreboard: { rows: [] }, advice: adviceWith([buyRow()]), regime: "onbekend", now: NOW });
  assert.equal(regime.currentRegime, "unknown");
  assert.equal(regime.currentRows.length, 0);
  assert.ok(regime.warnings.some((line) => /Nog geen afgeronde adviezen/.test(line)));
  assert.match(regime.summary, /Onbekend/);
});
