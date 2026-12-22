import { EXECUTION_COST_RATE, PAPER_BUDGET_EUR } from "./config.js";
import { COIN_IDS } from "./universe.js";
const DEFAULT_COST_RATE = EXECUTION_COST_RATE;

export const EXCLUDED_SHORT_TERM = new Set(["xrp", "ondo", "ripple", "ondo-finance"]);
const ALLOWED = new Set(Object.keys(COIN_IDS));
const STABLECOINS = new Set([
  "tether", "usd-coin", "dai", "first-digital-usd", "paypal-usd",
  "ethena-usde", "usds", "usd1-wlfi", "global-dollar", "united-stables"
]);

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function scoreCandidate(coin, btcChange) {
  const change = Number(coin.price_change_percentage_24h || 0);
  const volume = Number(coin.total_volume || 0);
  const marketCap = Number(coin.market_cap || 0);
  const volumeRatio = marketCap > 0 ? volume / marketCap : 0;
  const verticalMove = change >= 8;
  const liquid = marketCap >= 500000000 && volume >= 25000000;
  const riskOff = btcChange <= -2.5;
  const momentumAligned = change > 0.5 && change < 8 && btcChange > -1.5;
  const score = clamp(
    (liquid ? 35 : 0) + clamp(change * 4, -25, 25) +
    clamp(volumeRatio * 120, 0, 25) + (momentumAligned ? 15 : 0) -
    (verticalMove ? 35 : 0) - (riskOff ? 20 : 0),
    0,
    100
  );
  return { score: Math.round(score), liquid, verticalMove, riskOff, momentumAligned, volumeRatio };
}

export function calculatePlan({ price, pot = PAPER_BUDGET_EUR, stopPercent = 0.009, targetPercent = 0.05, costRate = DEFAULT_COST_RATE }) {
  const maxRisk = pot * 0.02;
  const riskPerEuro = stopPercent + costRate * 2;
  const allocation = Math.min(pot, maxRisk / riskPerEuro);
  const entryCost = allocation * costRate;
  const units = allocation / (price * (1 + costRate));
  const stopPrice = price * (1 - stopPercent);
  const targetPrice = price * (1 + targetPercent);
  const stopProceeds = units * stopPrice * (1 - costRate);
  const targetProceeds = units * targetPrice * (1 - costRate);
  const maxLoss = allocation - stopProceeds;
  const netProfit = targetProceeds - allocation;
  return {
    allocation, units, entryPrice: price, stopPrice, targetPrice, maxLoss, netProfit,
    netRiskReward: maxLoss > 0 ? netProfit / maxLoss : 0,
    valid: maxLoss <= maxRisk + 0.002 && netProfit >= Math.max(0.1, pot * 0.02) && netProfit / maxLoss >= 2
  };
}

// Indicative bid/ask economics for display before any paper signal is published.
// This is a scenario at unchanged spread, never a fill or prediction.
export function quoteEconomics(quote, allocation, targetPercent = 0.05, fee = DEFAULT_COST_RATE) {
  if (!(quote?.ask > 0 && quote.bid > 0 && quote.ask >= quote.bid && allocation > 0)) return null;
  const units=allocation/(quote.ask*(1+fee));
  const mid=(quote.ask+quote.bid)/2;
  const spread=quote.ask-quote.bid;
  const projectedExitBid=mid*(1+targetPercent)-spread/2;
  const gross=units*(projectedExitBid-quote.ask);
  const entryFee=units*quote.ask*fee;
  const exitFee=units*projectedExitBid*fee;
  return {at:quote.at,allocation,ask:quote.ask,bid:quote.bid,spreadPercent:100*spread/mid,
    spreadEurAtSize:units*spread,projectedExitBid,gross,fees:entryFee+exitFee,
    net:units*projectedExitBid*(1-fee)-allocation};
}

export function buildMarketAssessment({ global, coins, bitvavoPrices = {}, eligibleIds = null }) {
  const btc = coins.find((coin) => coin.id === "bitcoin");
  const btcChange = Number(btc?.price_change_percentage_24h || 0);
  const marketChange = Number(global?.market_cap_change_percentage_24h_usd || 0);
  const breadth = coins.length ? coins.filter((coin) => Number(coin.price_change_percentage_24h || 0) > 0).length / coins.length : 0;
  const riskOff = btcChange <= -2.5 || marketChange <= -3 || breadth < 0.3;
  const candidates = coins
    .filter((coin) => (eligibleIds ? eligibleIds.includes(coin.id) : ALLOWED.has(coin.id) && COIN_IDS[coin.id] === coin.symbol?.toUpperCase()) && !EXCLUDED_SHORT_TERM.has(coin.id) && !STABLECOINS.has(coin.id))
    .map((coin) => {
      const score = scoreCandidate(coin, btcChange);
      const bitvavoPrice = Number(bitvavoPrices[coin.symbol?.toUpperCase()] || 0);
      const eurPrice = bitvavoPrice;
      const plan = eurPrice > 0 ? calculatePlan({ price: eurPrice }) : null;
      return {
        id: coin.id, symbol: coin.symbol?.toUpperCase(), name: coin.name, eurPrice,
        tradableEur: bitvavoPrice > 0,
        change24h: Number(coin.price_change_percentage_24h || 0),
        volume: Number(coin.total_volume || 0), marketCap: Number(coin.market_cap || 0),
        ...score, plan,
        status: riskOff || !score.liquid || score.verticalMove || !score.momentumAligned || !plan?.valid ? "watchlist" : "setup"
      };
    })
    .filter((coin) => coin.liquid && coin.eurPrice > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
  return {
    generatedAt: new Date().toISOString(),
    regime: riskOff ? "risk-off" : btcChange > 1 && breadth > 0.55 ? "risk-on" : "neutral",
    btcChange, marketChange, breadth,
    btcDominance: Number(global?.market_cap_percentage?.btc || 0),
    candidates,
    signal: null,
    explanation: "Voorselectie; een fictief koopsignaal vereist nog 1u/4u/1d-bevestiging, volume-uitbraak of geldige retest en een vooraf gepubliceerde koopzone."
  };
}
