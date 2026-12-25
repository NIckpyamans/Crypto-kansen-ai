// Benchmarkhorde voor live activatie: vergelijk de paperbot na kosten met
// contant geld, BTC buy-and-hold en een gelijk gewogen mandje. Alleen-lezen;
// gebruikt dezelfde dagkaarsen en berekening als het dashboard.
import { benchmarkReturns } from "./strategy-leaderboard.js";

const BITVAVO = "https://api.bitvavo.com/v2";
const DAY_MS = 86400000;
export const BENCHMARK_HURDLE_SYMBOLS = Object.freeze(["BTC", "ETH", "SOL", "ADA", "LINK", "DOGE"]);

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const round = (value, digits = 2) => isNum(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

export function paperReturnPct(state) {
  const initial = Number(state?.initialCash);
  if (!(initial > 0)) return null;
  let realized = isNum(Number(state?.realized)) ? Number(state.realized) : null;
  if (realized === null) {
    realized = (Array.isArray(state?.events) ? state.events : [])
      .filter((event) => event?.type === "closed" && isNum(Number(event.net)))
      .reduce((total, event) => total + Number(event.net), 0);
  }
  return round((realized / initial) * 100, 2);
}

export function benchmarkHurdle({ paperRoiPct, benchmarks, startedAt = null, now = Date.now(), minDays = 7 } = {}) {
  const cashPct = 0;
  const btcPct = isNum(Number(benchmarks?.btcPct)) ? Number(benchmarks.btcPct) : null;
  const basketPct = isNum(Number(benchmarks?.basketPct)) ? Number(benchmarks.basketPct) : null;
  const available = isNum(paperRoiPct) && btcPct !== null && basketPct !== null;
  const excessVsCashPct = isNum(paperRoiPct) ? round(paperRoiPct - cashPct, 2) : null;
  const excessVsBtcPct = isNum(paperRoiPct) && btcPct !== null ? round(paperRoiPct - btcPct, 2) : null;
  const excessVsBasketPct = isNum(paperRoiPct) && basketPct !== null ? round(paperRoiPct - basketPct, 2) : null;
  const spanDays = isNum(startedAt) && startedAt > 0 ? Math.max(0, round((now - startedAt) / DAY_MS, 2)) : null;
  const periodOk = spanDays === null ? true : spanDays >= minDays;
  const beatsCash = isNum(paperRoiPct) && paperRoiPct > cashPct;
  const beatsBtc = isNum(paperRoiPct) && btcPct !== null && paperRoiPct > btcPct;
  const beatsBasket = isNum(paperRoiPct) && basketPct !== null && paperRoiPct > basketPct;
  const passed = available && periodOk && beatsCash && beatsBtc && beatsBasket;
  const blockers = [];
  if (!available) blockers.push({ code: "benchmark_unavailable", message: "Benchmarkdata voor BTC of het mandje ontbreekt; de vergelijking kan niet worden gemaakt." });
  if (!periodOk) blockers.push({ code: "evidence_period_too_short", message: `De meetperiode is ${spanDays} dagen; minimaal ${minDays} dagen nodig.` });
  if (isNum(paperRoiPct) && !beatsCash) blockers.push({ code: "underperforms_cash", message: `Paperrendement ${paperRoiPct}% is niet positief; contant geld (0%) is beter.` });
  if (isNum(paperRoiPct) && btcPct !== null && !beatsBtc) blockers.push({ code: "underperforms_btc", message: `Paperrendement ${paperRoiPct}% blijft achter bij BTC (${btcPct}%).` });
  if (isNum(paperRoiPct) && basketPct !== null && !beatsBasket) blockers.push({ code: "underperforms_basket", message: `Paperrendement ${paperRoiPct}% blijft achter bij het mandje (${basketPct}%).` });
  return { available, passed, paperRoiPct: isNum(paperRoiPct) ? round(paperRoiPct, 2) : null,
    cashPct, btcPct, basketPct, excessVsCashPct, excessVsBtcPct, excessVsBasketPct,
    startedAt: startedAt || null, spanDays, periodOk, minDays, beatsCash, beatsBtc, beatsBasket, blockers,
    note: "Paperrendement na kosten tegen contant (0%), BTC buy-and-hold en een gelijk gewogen mandje, uit dagkaarsen zonder kosten." };
}

async function fetchCandles(symbol, { fetcher, limit, timeoutMs = 6000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${BITVAVO}/${encodeURIComponent(symbol)}-EUR/candles?interval=1d&limit=${limit}`;
    const response = await fetcher(url, { method: "GET", signal: controller.signal, headers: { Accept: "application/json" } });
    if (!response?.ok) return null;
    const body = await response.json();
    return Array.isArray(body) && body.length ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchBenchmarkHurdle({ state = null, now = Date.now(), fetcher = fetch,
  startedAt = state?.startedAt, minDays = 7, symbols = BENCHMARK_HURDLE_SYMBOLS } = {}) {
  const start = Number(startedAt);
  if (!(start > 0) || !(now > start)) {
    return benchmarkHurdle({ paperRoiPct: paperReturnPct(state), benchmarks: {}, startedAt: start, now, minDays });
  }
  const days = Math.max(1, Math.ceil((now - start) / DAY_MS));
  const limit = Math.min(1000, Math.max(2, days + 5));
  const results = await Promise.allSettled((Array.isArray(symbols) ? symbols : []).map(async (symbol) => {
    const candles = await fetchCandles(symbol, { fetcher, limit });
    return [symbol, candles];
  }));
  const candlesBySymbol = {};
  for (const result of results) {
    if (result.status !== "fulfilled" || !Array.isArray(result.value?.[1])) continue;
    candlesBySymbol[result.value[0]] = result.value[1];
  }
  const benchmarks = benchmarkReturns({ candlesBySymbol, startedAt: start, now });
  return benchmarkHurdle({ paperRoiPct: paperReturnPct(state), benchmarks, startedAt: start, now, minDays });
}

export async function benchmarkBlockers({ state = null, now = Date.now(), fetcher = fetch, minDays = 7 } = {}) {
  const hurdle = await fetchBenchmarkHurdle({ state, now, fetcher, minDays });
  return { hurdle, blockers: hurdle.blockers };
}
