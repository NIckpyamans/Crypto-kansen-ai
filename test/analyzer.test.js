import test from "node:test";
import assert from "node:assert/strict";
import { buildMarketAssessment, calculatePlan, scoreCandidate } from "../lib/analyzer.js";

test("blocks a vertical move from becoming a setup", () => {
  const coin = {
    id: "chainlink", symbol: "link", name: "Chainlink", current_price: 14,
    price_change_percentage_24h: 12, total_volume: 500000000, market_cap: 8000000000
  };
  assert.equal(scoreCandidate(coin, 1).verticalMove, true);
  const result = buildMarketAssessment({
    global: {},
    coins: [{ id: "bitcoin", price_change_percentage_24h: 1 }, coin],
    bitvavoPrices: { LINK: 14 }
  });
  assert.equal(result.candidates[0].status, "watchlist");
});

test("position plan respects two percent pot risk on the current budget", () => {
  const plan = calculatePlan({ price: 100 });
  assert.ok(plan.maxLoss <= 1);
  assert.ok(plan.netRiskReward >= 2);
  assert.ok(plan.allocation <= 50);
});

test("excludes XRP and ONDO from short-term candidates", () => {
  const base = {
    current_price: 1, price_change_percentage_24h: 2,
    total_volume: 100000000, market_cap: 1000000000
  };
  const result = buildMarketAssessment({
    global: { market_cap_change_percentage_24h_usd: 1 },
    coins: [
      { ...base, id: "bitcoin", symbol: "btc", name: "Bitcoin" },
      { ...base, id: "xrp", symbol: "xrp", name: "XRP" },
      { ...base, id: "ondo", symbol: "ondo", name: "Ondo" }
    ],
    bitvavoPrices: { BTC: 70000, XRP: 1.2, ONDO: 0.4 }
  });
  assert.ok(!result.candidates.some((coin) => ["xrp", "ondo"].includes(coin.id)));
});

test("requires a real Bitvavo EUR market and removes stablecoins", () => {
  const base = {
    current_price: 1, price_change_percentage_24h: 2,
    total_volume: 100000000, market_cap: 1000000000
  };
  const result = buildMarketAssessment({
    global: {},
    coins: [
      { ...base, id: "bitcoin", symbol: "btc", name: "Bitcoin" },
      { ...base, id: "tether", symbol: "usdt", name: "Tether" },
      { ...base, id: "monero", symbol: "xmr", name: "Monero" }
    ],
    bitvavoPrices: { BTC: 70000, USDT: 0.86 }
  });
  assert.deepEqual(result.candidates.map((coin) => coin.symbol), ["BTC"]);
});
