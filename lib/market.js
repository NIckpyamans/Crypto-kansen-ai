import { buildMarketAssessment, calculatePlan } from "./analyzer.js";
import { confirmTechnicalSetup } from "./technical.js";

const COINGECKO = "https://api.coingecko.com/api/v3";
const BITVAVO = "https://api.bitvavo.com/v2";

const timeoutFetch = async (url, timeoutMs = 9000) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json", "User-Agent": "crypto-kansen-ai/2.0" } });
    if (!response.ok) throw new Error(`${new URL(url).hostname}_http_${response.status}`);
    return await response.json();
  } finally { clearTimeout(timeout); }
};

function quotesFromTickers(tickers, now) {
  const quotes = {};
  for (const item of Array.isArray(tickers) ? tickers : []) {
    if (!String(item.market || "").endsWith("-EUR")) continue;
    const symbol = item.market.slice(0, -4);
    const bid = Number(item.bid || item.last);
    const ask = Number(item.ask || item.last);
    if (!(bid > 0 && ask >= bid)) continue;
    quotes[symbol] = { symbol, bid, ask, at: Number(item.timestamp) || now };
  }
  return quotes;
}

async function technicalFor(symbol, now) {
  const market = `${symbol}-EUR`;
  const [oneHour, fourHour, oneDay] = await Promise.all([
    timeoutFetch(`${BITVAVO}/${market}/candles?interval=1h&limit=100`),
    timeoutFetch(`${BITVAVO}/${market}/candles?interval=4h&limit=100`),
    timeoutFetch(`${BITVAVO}/${market}/candles?interval=1d&limit=100`)
  ]);
  return confirmTechnicalSetup({ oneHour, fourHour, oneDay, now });
}

export async function collectMarket(now = Date.now()) {
  const [globalResponse, coins, tickers] = await Promise.all([
    timeoutFetch(`${COINGECKO}/global`),
    timeoutFetch(`${COINGECKO}/coins/markets?vs_currency=eur&order=market_cap_desc&per_page=100&page=1&sparkline=false&price_change_percentage=24h`),
    timeoutFetch(`${BITVAVO}/ticker/24h`)
  ]);
  const quotes = quotesFromTickers(tickers, now);
  const prices = Object.fromEntries(Object.entries(quotes).map(([symbol, quote]) => [symbol, (quote.bid + quote.ask) / 2]));
  const assessment = buildMarketAssessment({ global: globalResponse.data || {}, coins, bitvavoPrices: prices });
  const candidates = await Promise.all(assessment.candidates.slice(0, 5).map(async (candidate) => {
    const technical = await technicalFor(candidate.symbol, now).catch(() => ({ available: false }));
    const quote = quotes[candidate.symbol];
    const plan = quote ? calculatePlan({ price: quote.ask, pot: 5 }) : null;
    const confirmed = assessment.regime !== "risk-off" && candidate.momentumAligned && !candidate.verticalMove &&
      technical.aligned === true && technical.structure === true && technical.volumeConfirmed === true && plan?.valid === true;
    return { ...candidate, technical, plan, quote, confirmed, status: confirmed ? "confirmed-watch" : "watchlist" };
  }));
  return {
    ...assessment,
    generatedAt: new Date(now).toISOString(),
    candidates: candidates.sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.score - a.score).slice(0, 3),
    quotes,
    sources: { coingecko: "https://www.coingecko.com/", bitvavo: "https://bitvavo.com/" }
  };
}
