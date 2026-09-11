import { buildMarketAssessment } from "../lib/analyzer.js";
import { confirmTechnicalSetup } from "../lib/technical.js";

const COINGECKO = "https://api.coingecko.com/api/v3";
const BITVAVO = "https://api.bitvavo.com/v2";

async function fetchJson(url, timeoutMs = 9000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json", "User-Agent": "crypto-kansen-ai/1.0" }
    });
    if (!response.ok) throw new Error(new URL(url).hostname + " gaf HTTP " + response.status);
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function bitvavoMap(tickers) {
  const result = {};
  for (const item of Array.isArray(tickers) ? tickers : []) {
    if (!String(item.market || "").endsWith("-EUR")) continue;
    const symbol = String(item.market).replace("-EUR", "");
    const bid = Number(item.bid);
    const ask = Number(item.ask);
    const last = Number(item.last);
    result[symbol] = bid > 0 && ask > 0 ? (bid + ask) / 2 : last;
  }
  return result;
}

async function technicalFor(symbol) {
  const market = symbol + "-EUR";
  const [oneHour, fourHour, oneDay] = await Promise.all([
    fetchJson(BITVAVO + "/" + market + "/candles?interval=1h&limit=100"),
    fetchJson(BITVAVO + "/" + market + "/candles?interval=4h&limit=100"),
    fetchJson(BITVAVO + "/" + market + "/candles?interval=1d&limit=100")
  ]);
  return confirmTechnicalSetup({ oneHour, fourHour, oneDay });
}

export default async function handler(request, response) {
  if (request.method !== "GET") return response.status(405).json({ error: "method_not_allowed" });
  try {
    const [globalResponse, coins, tickers] = await Promise.all([
      fetchJson(COINGECKO + "/global"),
      fetchJson(COINGECKO + "/coins/markets?vs_currency=eur&order=market_cap_desc&per_page=100&page=1&sparkline=false&price_change_percentage=24h"),
      fetchJson(BITVAVO + "/ticker/24h").catch(() => [])
    ]);
    const assessment = buildMarketAssessment({
      global: globalResponse.data || {},
      coins: Array.isArray(coins) ? coins : [],
      bitvavoPrices: bitvavoMap(tickers)
    });
    assessment.candidates = await Promise.all(
      assessment.candidates.map(async (candidate) => {
        const technical = await technicalFor(candidate.symbol).catch(() => ({ available: false }));
        const fullyConfirmed = assessment.regime !== "risk-off" && technical.aligned &&
          technical.structure && technical.volumeConfirmed && candidate.plan?.valid && !candidate.verticalMove;
        return {
          ...candidate,
          technical,
          status: fullyConfirmed ? "confirmed-watch" : "watchlist",
          activationRequired: fullyConfirmed
            ? "Publiceer eerst een exacte koopzone; activeer pas wanneer die zone daarna werkelijk wordt geraakt."
            : "Geen activatie: technische bevestiging is onvolledig."
        };
      })
    );
    response.setHeader("Cache-Control", "no-store");
    return response.status(200).json({
      ...assessment,
      sources: { coingecko: "https://www.coingecko.com/", bitvavo: "https://bitvavo.com/" },
      ledger: { startedAt: "2026-09-02", cash: 20, openPositions: [], realizedResult: 0, wins: 0, losses: 0 },
      holdings: []
    });
  } catch (error) {
    return response.status(503).json({
      error: "market_data_unavailable",
      message: error?.message || "Marktdata kon niet worden geladen.",
      generatedAt: new Date().toISOString()
    });
  }
}
