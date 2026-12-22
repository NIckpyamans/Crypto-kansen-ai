// Onafhankelijke prijscontrole tegen Kraken voor de datapoort van de desk.
// Alleen openbare endpoints, geen sleutels en geen orders.
import { compareKraken } from "./kraken.js";

async function getKraken(url, fetcher, timeoutMs) {
  const response = await fetcher(url, { method: "GET", redirect: "error",
    signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
  let data;
  try { data = await response.json(); } catch { throw Error("kraken_invalid_response"); }
  if (!response.ok || (Array.isArray(data?.error) && data.error.length) || !data?.result) {
    throw Error("kraken_unavailable");
  }
  return data.result;
}

export async function crossCheckSymbol({ symbol, quote, fetcher = fetch, now = Date.now(), timeoutMs = 5000 } = {}) {
  const cleanSymbol = String(symbol || "").toUpperCase();
  if (!/^[A-Z0-9]{2,15}$/.test(cleanSymbol) || !quote) {
    return { status: "unavailable", source: "Kraken", checkedAt: now };
  }
  try {
    const [pairs, tickers] = await Promise.all([
      getKraken("https://api.kraken.com/0/public/AssetPairs", fetcher, timeoutMs),
      getKraken("https://api.kraken.com/0/public/Ticker", fetcher, timeoutMs)
    ]);
    return compareKraken(cleanSymbol, quote, pairs, tickers, now);
  } catch (error) {
    return { status: "unavailable", source: "Kraken", checkedAt: now,
      error: String(error?.message || "kraken_unavailable").slice(0, 120) };
  }
}
