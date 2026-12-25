// Pure market helpers for the desk: normalising tickers and summarising the
// order book, recent trades, EMA series and scout picks. No network access.
import { MAX_SPREAD_PCT } from "./config.js";

export const DISPLAY_LEVELS = 7;
export const TRADE_LIMIT = 30;
export const SCOUT_PICK_LIMIT = 3;
const sum = (values) => values.reduce((total, value) => total + value, 0);

export function normalizeMarketRows(tickers, markets = [], now = Date.now()) {
  const statusByMarket = new Map((Array.isArray(markets) ? markets : []).map((m) => [m.market, m]));
  const rows = [];
  for (const item of Array.isArray(tickers) ? tickers : []) {
    const market = String(item?.market || "");
    if (!market.endsWith("-EUR")) continue;
    const symbol = String(item.base || market.slice(0, -4)).toUpperCase();
    if (!/^[A-Z0-9]{2,15}$/.test(symbol)) continue;
    const bid = Number(item.bid), ask = Number(item.ask);
    if (!(bid > 0 && ask >= bid)) continue;
    const info = statusByMarket.get(market);
    if (info && info.status !== "trading") continue;
    const mid = (bid + ask) / 2;
    const last = Number(item.last), open = Number(item.open), high = Number(item.high), low = Number(item.low);
    const price = Number.isFinite(last) && last > 0 ? last : mid;
    const timestamp = Number(item.timestamp);
    rows.push({
      symbol, market, bid, ask, mid, price,
      open: Number.isFinite(open) && open > 0 ? open : null,
      high: Number.isFinite(high) && high > 0 ? high : null,
      low: Number.isFinite(low) && low > 0 ? low : null,
      change24h: Number.isFinite(open) && open > 0 ? (price / open - 1) * 100 : null,
      rangePct: Number.isFinite(high) && high > 0 && Number.isFinite(low) && low > 0 ? ((high - low) / low) * 100 : null,
      spreadPct: ((ask - bid) / mid) * 100,
      volumeQuote: Number(item.volumeQuote) || 0,
      timestamp: Number.isFinite(timestamp) ? timestamp : null,
      stale: !Number.isFinite(timestamp) || now - timestamp > 5 * 60 * 1000,
      trading: info ? info.status === "trading" : true
    });
  }
  return rows;
}

export function emaSeries(values, period) {
  const source = Array.isArray(values) ? values.map(Number) : [];
  const result = [];
  let current = null;
  for (let i = 0; i < source.length; i++) {
    if (i < period - 1 || !Number.isFinite(source[i])) { result.push(null); continue; }
    if (i === period - 1) {
      const seed = source.slice(0, period);
      current = seed.every(Number.isFinite) ? sum(seed) / period : null;
    } else if (current !== null) {
      current = source[i] * (2 / (period + 1)) + current * (1 - 2 / (period + 1));
    }
    result.push(current);
  }
  return result;
}

export function summarizeOrderBook(raw, now = Date.now()) {
  const empty = { available: false, bids: [], asks: [], mid: null, spreadPct: null, bestBid: null, bestAsk: null,
    bidValue: 0, askValue: 0, depth2pct: 0, imbalancePct: 0, largestBid: null, largestAsk: null, levels: 0, updatedAt: now };
  if (!raw || !Array.isArray(raw.bids) || !Array.isArray(raw.asks)) return empty;
  const parse = (list) => list.map((row) => Array.isArray(row)
    ? { price: Number(row[0]), size: Number(row[1]) }
    : { price: Number(row?.price), size: Number(row?.size) })
    .filter((row) => Number.isFinite(row.price) && row.price > 0 && Number.isFinite(row.size) && row.size > 0)
    .map((row) => ({ ...row, value: row.price * row.size }));
  const rawBids = parse(raw.bids).sort((a, b) => b.price - a.price);
  const rawAsks = parse(raw.asks).sort((a, b) => a.price - b.price);
  if (!rawBids.length || !rawAsks.length) return empty;
  const bestBid = rawBids[0].price, bestAsk = rawAsks[0].price;
  if (!(bestAsk >= bestBid)) return empty;
  const mid = (bestBid + bestAsk) / 2;
  const bidValue = sum(rawBids.map((row) => row.value));
  const askValue = sum(rawAsks.map((row) => row.value));
  const depth2pct = sum(rawBids.filter((row) => row.price >= mid * 0.98).map((row) => row.value)) +
    sum(rawAsks.filter((row) => row.price <= mid * 1.02).map((row) => row.value));
  const wall = (list) => {
    const best = list.reduce((top, row) => (!top || row.value > top.value ? row : top), null);
    return best ? { price: best.price, size: best.size, value: best.value } : null;
  };
  const display = (list) => {
    let cumulative = 0;
    return list.slice(0, DISPLAY_LEVELS).map((row) => {
      cumulative += row.value;
      return { price: row.price, size: row.size, value: row.value, cumulative };
    });
  };
  return {
    available: true, bids: display(rawBids), asks: display(rawAsks).reverse(),
    mid, spreadPct: ((bestAsk - bestBid) / mid) * 100, bestBid, bestAsk,
    bidValue, askValue, depth2pct,
    imbalancePct: bidValue + askValue > 0 ? ((bidValue - askValue) / (bidValue + askValue)) * 100 : 0,
    largestBid: wall(rawBids), largestAsk: wall(rawAsks), levels: rawBids.length + rawAsks.length, updatedAt: now
  };
}

export function summarizeTrades(rows, now = Date.now()) {
  const list = (Array.isArray(rows) ? rows : []).map((row) => {
    const price = Number(row?.price), size = Number(row?.amount ?? row?.size), at = Number(row?.timestamp ?? row?.at);
    return { price, size, side: row?.side === "buy" ? "buy" : "sell", at, value: price * size };
  }).filter((trade) => Number.isFinite(trade.price) && trade.price > 0 && Number.isFinite(trade.size) && trade.size > 0 && Number.isFinite(trade.at))
    .sort((a, b) => a.at - b.at).slice(-TRADE_LIMIT);
  const buyValue = sum(list.filter((trade) => trade.side === "buy").map((trade) => trade.value));
  const sellValue = sum(list.filter((trade) => trade.side === "sell").map((trade) => trade.value));
  const largest = list.reduce((top, trade) => (!top || trade.value > top.value ? trade : top), null);
  return {
    available: list.length > 0, trades: [...list].reverse().slice(0, 12), count: list.length,
    buyValue, sellValue, netFlow: buyValue - sellValue,
    largest: largest ? { price: largest.price, size: largest.size, side: largest.side, value: largest.value, at: largest.at } : null,
    lastAt: list.length ? list[list.length - 1].at : null, updatedAt: now
  };
}

export function selectScoutPicks(markets, limit = SCOUT_PICK_LIMIT) {
  return (Array.isArray(markets) ? markets : [])
    .filter((m) => Number.isFinite(m.change24h) && m.change24h > 0.5 && m.change24h < 8 && m.spreadPct <= MAX_SPREAD_PCT && m.volumeQuote >= 250000 && !m.stale)
    .map((m) => ({ ...m, scoutScore: m.change24h * Math.log10(Math.max(10, m.volumeQuote)) }))
    .sort((a, b) => b.scoutScore - a.scoutScore).slice(0, limit);
}
