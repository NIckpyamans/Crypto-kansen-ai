import test from "node:test";
import assert from "node:assert/strict";
import { wilsonBand, expectedValueForAdvice, adviceExpectedValues, expectedValueForLiveEntry } from "../lib/expected-value.js";
import { buildAdviceSensitivity } from "../lib/advice-sensitivity.js";
import { buildAdvice } from "../lib/bot-advice.js";
import { buildConsensus } from "../lib/consensus.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const calibration = (n, hitRate) => ({ calibration: [{ id: "70-100", min: 70, max: 100, horizons: { "4h": { n, hitRate } } }],
  costPct: 0.5, net: { advice: [] } });
const buyRow = (overrides = {}) => ({ side: "buy", advice: "KOOP", symbol: "BTC", score: 80, price: 100,
  levels: { entry: 100, stop: 99, target: 105 }, ...overrides });

test("Wilson band lies around the observed rate and is empty without samples", () => {
  assert.deepEqual(wilsonBand(0, 0), { low: null, high: null });
  const band = wilsonBand(30, 40);
  assert.ok(band.low > 0.55 && band.low < 0.7);
  assert.ok(band.high > 0.8 && band.high < 0.9);
  assert.equal(wilsonBand(0, 10).low, 0);
});

test("advice expected value is positive, negative, undecided or has too little data", () => {
  const positive = expectedValueForAdvice({ row: buyRow(), scoreboard: calibration(40, 75) });
  assert.equal(positive.available, true);
  assert.equal(positive.hitRatePct, 75);
  assert.equal(positive.rewardPct, 5);
  assert.equal(positive.riskPct, -1);
  assert.equal(positive.netPct, 3);
  assert.equal(positive.verdict, "positief");
  assert.equal(positive.netEur, 0.75);

  const negative = expectedValueForAdvice({ row: buyRow(), scoreboard: calibration(60, 10) });
  assert.equal(negative.verdict, "negatief");
  assert.ok(negative.netPct < 0);
  assert.ok(negative.netHighPct < 0);

  const undecidedRow = buyRow({ levels: { entry: 100, stop: 98, target: 102 } });
  const undecided = expectedValueForAdvice({ row: undecidedRow, scoreboard: calibration(40, 60) });
  assert.equal(undecided.verdict, "onbeslist");

  const thin = expectedValueForAdvice({ row: buyRow(), scoreboard: calibration(5, 80) });
  assert.equal(thin.verdict, "onvoldoende_data");
  assert.match(thin.note, /5 van 20/);

  const sell = expectedValueForAdvice({ row: buyRow({ side: "sell" }), scoreboard: calibration(40, 75) });
  assert.equal(sell.available, false);

  const noLevels = expectedValueForAdvice({ row: buyRow({ levels: { entry: 100, stop: 101, target: 105 } }), scoreboard: calibration(40, 75) });
  assert.equal(noLevels.available, false);
});

test("advice expected values honor book cost when available and fall back to 0.5%", () => {
  const advice = { symbol: "BTC", side: "buy", buyAdvices: [buyRow(), buyRow({ symbol: "ETH", advice: "KOOPKANDIDAAT", score: 55 })] };
  const board = calibration(30, 70);
  board.calibration.push({ id: "55-69", min: 55, max: 69, horizons: { "4h": { n: 30, hitRate: 70 } } });
  const withBook = adviceExpectedValues({ advice, scoreboard: board, depthCost: { available: true, costPct: 0.9 }, allocationEur: 20 });
  assert.equal(withBook.costPct, 0.9);
  assert.equal(withBook.items.length, 2);
  assert.equal(withBook.selected.symbol, "BTC");
  assert.ok(withBook.selected.netPct < 3);
  const withoutBook = adviceExpectedValues({ advice, scoreboard: board, depthCost: { available: false }, allocationEur: 20 });
  assert.equal(withoutBook.costPct, 0.5);
  assert.match(withoutBook.note, /Geen garantie/);
});

test("live entry expected value blocks only when measured expectation is negative", () => {
  const position = { entry: 100, stop: 99, target: 105 };
  const winners = Array.from({ length: 12 }, (_, index) => ({ type: "closed", net: 0.2 + index * 0.01 }));
  const positive = expectedValueForLiveEntry({ state: { events: winners }, position, orderEur: 25 });
  assert.equal(positive.verdict, "positief");
  assert.equal(positive.blocker, null);
  assert.equal(positive.sample, 12);

  const losers = Array.from({ length: 15 }, () => ({ type: "closed", net: -0.2 }));
  const negative = expectedValueForLiveEntry({ state: { events: losers }, position, orderEur: 25 });
  assert.equal(negative.verdict, "negatief");
  assert.equal(negative.blocker.code, "negative_expected_value");
  assert.ok(negative.netHighEur < 0);

  const thin = expectedValueForLiveEntry({ state: { events: winners.slice(0, 3) }, position, orderEur: 25 });
  assert.equal(thin.verdict, "onvoldoende_data");
  assert.equal(thin.blocker, null);
});

const agent = (id, name, overrides = {}) => ({
  id, name, color: "#60a5fa", role: `${name}-rol`, status: "OK", verdict: "OK",
  headline: `${name} meldt iets.`, summary: "", nextSteps: [], ...overrides
});

test("sensitivity shows which single bot change would turn the advice into a buy", () => {
  const agents = [
    agent("chief", "CHIEF", { verdict: "RISK_ON" }),
    agent("scout", "SCOUT", { verdict: "KANS", symbol: "BTC" }),
    agent("rug", "RUG", { verdict: "WAARSCHUWING" }),
    agent("whale", "WHALE", { verdict: "NEUTRAL" }),
    agent("sniper", "SNIPER", { status: "WAITING", verdict: "WAITING" }),
    agent("risk", "RISK", { status: "OK", verdict: "OK" }),
    agent("exit", "EXIT", { status: "IDLE", verdict: "IDLE" }),
    agent("shill", "SHILL", { status: "CALM", verdict: "CALM" }),
    agent("signal", "SIGNAL", { verdict: "OK" }),
    agent("journal", "JOURNAL", {})
  ];
  const quote = { symbol: "BTC", bid: 100, ask: 100.1, mid: 100.05, price: 100.05, spreadPct: 0.1 };
  const markets = [quote];
  const portfolio = { cash: 25, position: null, pending: null };
  const consensus = buildConsensus(agents, { selected: "BTC" });
  const initial = buildAdvice({ agents, consensus, markets, selectedMarket: quote, selected: "BTC", portfolio, previous: null, now: NOW }).advice;
  assert.equal(initial.verdict, "KOOPKANDIDAAT");

  const sensitivity = buildAdviceSensitivity({ advice: initial, agents, selected: "BTC", markets, selectedMarket: quote, portfolio, now: NOW });
  assert.match(sensitivity.note, /Illustratie/);
  const ready = sensitivity.items.find((item) => item.key === "sniper_ready");
  assert.equal(ready.changed, true);
  assert.equal(ready.before, "KOOPKANDIDAAT");
  assert.equal(ready.after, "KOOP");
  assert.equal(sensitivity.items[0].changed, true, "changing scenarios are listed first");
  const unchanged = sensitivity.items.find((item) => item.key === "chief_risk_on");
  assert.equal(unchanged.changed, false);
});
