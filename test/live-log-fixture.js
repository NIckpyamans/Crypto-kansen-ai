// Shared ledger fixture for the live-log unit and HTTP route tests.
export const LIVE_LOG_T0 = Date.parse("2026-12-22T10:00:00Z");
export const LIVE_LOG_MIN = 60000;

export function liveLogFixture({ buyOrderId = "b2", sellOrderId = "s2" } = {}) {
  const T0 = LIVE_LOG_T0, MIN = LIVE_LOG_MIN;
  return {
    live: {
      trades: [
        { symbol: "BTC", buyOrderId: "b1", sellOrderId: "s1", spentEur: 10, proceedsEur: 10.4, pnlEur: 0.4,
          day: "2026-12-20", at: T0 - 2 * MIN },
        { symbol: "ETH", buyOrderId, sellOrderId, spentEur: 20, proceedsEur: 19.5, pnlEur: -0.5,
          day: "2026-12-22", at: T0, units: 0.01, partial: true, buyFeePaid: 0.05, sellFeePaid: 0.03,
          feeCurrency: "EUR", buyAveragePrice: 2000, sellAveragePrice: 1950, spreadAtDecisionPct: 0.12, holdMs: 3600000 }
      ],
      audit: [
        { type: "live-buy", symbol: "BTC", orderId: "b1", filledAmount: 0.0001, filledAmountQuote: 10, averagePrice: 100000,
          feePaid: 0.025, feeCurrency: "EUR", amountQuote: 10, at: T0 - 60 * MIN },
        { type: "live-sell", symbol: "BTC", orderId: "s1", filledAmount: 0.0001, filledAmountQuote: 10.4, averagePrice: 104000,
          feePaid: 0.026, feeCurrency: "EUR", at: T0 - 2 * MIN }
      ]
    },
    events: [
      { type: "opened", symbol: "BTC", at: T0 - 60 * MIN, price: 100000, units: 0.0001 },
      { type: "closed", symbol: "BTC", at: T0 - 2 * MIN, price: 104000, net: 0.35, reason: "target" },
      { type: "opened", symbol: "ETH", at: T0 - 10 * MIN, price: 2000, units: 0.01 },
      { type: "closed", symbol: "ETH", at: T0, price: 1950, net: -0.52, reason: "stop" }
    ]
  };
}
