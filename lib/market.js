import { buildMarketAssessment, calculatePlan } from "./analyzer.js";
import { confirmTechnicalSetup, normalizeCandles } from "./technical.js";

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

export function quotesFromTickers(tickers, now) {
  const quotes = {};
  for (const item of Array.isArray(tickers) ? tickers : []) {
    if (!String(item.market || "").endsWith("-EUR")) continue;
    const symbol = item.market.slice(0, -4);
    const bid = Number(item.bid);
    const ask = Number(item.ask);
    if (!(bid > 0 && ask >= bid)) continue;
    quotes[symbol] = { symbol, bid, ask, at: Number(item.timestamp) || now };
  }
  return quotes;
}

async function technicalFor(symbol, now) {
  const market = `${symbol}-EUR`;
  const results = await Promise.allSettled([
    timeoutFetch(`${BITVAVO}/${market}/candles?interval=5m&limit=100`),
    timeoutFetch(`${BITVAVO}/${market}/candles?interval=15m&limit=100`),
    timeoutFetch(`${BITVAVO}/${market}/candles?interval=1h&limit=100`),
    timeoutFetch(`${BITVAVO}/${market}/candles?interval=4h&limit=100`),
    timeoutFetch(`${BITVAVO}/${market}/candles?interval=1d&limit=100`)
  ]);
  const names = ["fiveMinute", "fifteenMinute", "oneHour", "fourHour", "oneDay"];
  const frames = { now };
  results.forEach((result, i) => { frames[names[i]] = result.status === "fulfilled" ? result.value : []; });
  const technical = confirmTechnicalSetup(frames);
  results.forEach((result, i) => {
    if (result.status === "rejected") technical[names[i]] = { available: false, reason: "source_unavailable" };
  });
  return { technical, candles: normalizeCandles(frames.fiveMinute).filter(c => c.timestamp + 300000 <= now).slice(-60) };
}

export async function collectMarket(now = Date.now(), trackedSymbols = []) {
  const results = await Promise.allSettled([
    timeoutFetch(`${COINGECKO}/global`),
    timeoutFetch(`${COINGECKO}/coins/markets?vs_currency=eur&order=market_cap_desc&per_page=250&page=1&sparkline=false&price_change_percentage=24h`),
    timeoutFetch(`${BITVAVO}/ticker/24h`)
  ]);
  const [globalResponse, coins, tickers] = results.map(r => r.status === "fulfilled" ? r.value : null);
  const sourcesHealthy = Boolean(globalResponse?.data && Array.isArray(coins) && coins.length && Array.isArray(tickers) && tickers.length);
  const quotes = quotesFromTickers(tickers, now);
  const prices = Object.fromEntries(Object.entries(quotes).map(([symbol, quote]) => [symbol, (quote.bid + quote.ask) / 2]));
  const assessment = sourcesHealthy ? buildMarketAssessment({ global: globalResponse.data, coins, bitvavoPrices: prices })
    : { regime: "unknown", candidates: [], btcChange: null, breadth: null };
  const symbols = [...new Set([...assessment.candidates.slice(0, 12).map(c => c.symbol), ...trackedSymbols, "BTC"])];
  const tracked = Object.fromEntries(await Promise.all(symbols.map(async symbol => {
    const data = await technicalFor(symbol, now);
    return [symbol, { symbol, ...data }];
  })));
  const candidates = await Promise.all(assessment.candidates.slice(0, 12).map(async (candidate) => {
    const technical = tracked[candidate.symbol].technical;
    const quote = quotes[candidate.symbol];
    const plan = quote ? calculatePlan({ price: quote.ask, pot: 5 }) : null;
    const confirmed = assessment.regime !== "risk-off" && candidate.momentumAligned && !candidate.verticalMove &&
      technical.aligned === true && technical.structure === true && technical.volumeConfirmed === true && plan?.valid === true;
    return { ...candidate, technical, plan, quote, confirmed, status: confirmed ? "confirmed-watch" : "watchlist" };
  }));
  const chartSymbol = trackedSymbols[0] || candidates[0]?.symbol || "BTC";
  return {
    ...assessment,
    generatedAt: new Date(now).toISOString(),
    candidates: candidates.sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.score - a.score).slice(0, 3),
    quotes,
    tracked,
    chart: { symbol: chartSymbol, interval: "5m", candles: tracked[chartSymbol]?.candles || [] },
    health: {
      checkedAt: now,
      ok: sourcesHealthy && Object.keys(quotes).length > 0 && symbols.every(symbol => tracked[symbol].technical.available && quotes[symbol]),
      sources: { coingeckoGlobal: Boolean(globalResponse?.data), coingeckoMarkets: Boolean(coins?.length), bitvavoQuotes: Object.keys(quotes).length > 0 },
      frames: Object.fromEntries(symbols.map(symbol => [symbol, tracked[symbol].technical]))
    },
    sources: { coingecko: "https://www.coingecko.com/", bitvavo: "https://bitvavo.com/" }
  };
}

