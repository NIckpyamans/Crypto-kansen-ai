import { COIN_IDS } from './universe.js';

// CoinGecko's last verified identities and market caps are used only as a
// conservative universe boundary. Momentum and volume come from fresh EUR data.
export function bitvavoFallbackCoins({ coinRecord, tickers, quotes, now }) {
  if (!Array.isArray(coinRecord?.data) || !Number.isFinite(coinRecord.fetchedAt) ||
      coinRecord.fetchedAt > now || now - coinRecord.fetchedAt > 7 * 86400000) return null;
  const byMarket = new Map((Array.isArray(tickers) ? tickers : []).map(t => [t.market, t]));
  const coins = coinRecord.data.filter(c => COIN_IDS[c.id] === String(c.symbol).toUpperCase() &&
    Number(c.market_cap) >= 500000000 && Number(c.total_volume) >= 25000000).flatMap(c => {
    const symbol = COIN_IDS[c.id];
    const ticker = byMarket.get(`${symbol}-EUR`);
    const quote = quotes[symbol];
    const open = Number(ticker?.open), last = Number(ticker?.last);
    const timestamp = Number(ticker?.timestamp), start = Number(ticker?.startTimestamp);
    const mid = quote && (Number(quote.bid) + Number(quote.ask)) / 2;
    if (!quote || !(open > 0 && last > 0 && Number(ticker?.volumeQuote) >= 1000000) ||
        !(mid > 0) || Math.abs(last / mid - 1) > .02 ||
        !Number.isFinite(timestamp) || timestamp > now + 90000 || now - timestamp > 120000 ||
        !Number.isFinite(start) || timestamp - start < 23 * 3600000 || timestamp - start > 25 * 3600000) return [];
    return [{ ...c, price_change_percentage_24h: (last / open - 1) * 100 }];
  });
  return coins.some(c => c.id === 'bitcoin') && coins.length >= 10 ? coins : null;
}
