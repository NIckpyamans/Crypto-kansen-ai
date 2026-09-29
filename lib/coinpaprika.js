import { COIN_IDS } from './universe.js';

const clean = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const namesBySymbol = Object.fromEntries(Object.entries(COIN_IDS).map(([id, symbol]) => [symbol, id]));

export function coinpaprikaGlobal(data, now) {
  const updated = Number(data?.last_updated) * 1000;
  const change = data?.market_cap_change_24h;
  if (!Number.isFinite(updated) || updated > now + 90000 || now - updated > 2 * 3600000 ||
      !Number.isFinite(change) || !(Number(data?.market_cap_usd) > 0)) throw Error('coinpaprika_global_stale_or_invalid');
  return { market_cap_change_percentage_24h_usd:change,market_cap_percentage:{btc:Number(data.bitcoin_dominance_percentage)},observedAt:updated };
}

export function coinpaprikaCoins(rows, assets, now) {
  if (!Array.isArray(rows) || !Array.isArray(assets)) throw Error('coinpaprika_coins_invalid');
  const assetNames = new Map(assets.map(a => [a.symbol, clean(a.name)]));
  const counts = new Map();
  for (const row of rows) {
    const key=`${String(row.symbol || '').toUpperCase()}:${clean(row.name)}`;
    counts.set(key,(counts.get(key) || 0) + 1);
  }
  const coins = rows.flatMap(row => {
    const symbol = String(row.symbol || '').toUpperCase();
    const id = namesBySymbol[symbol];
    const quote = row.quotes?.EUR;
    const updated = Date.parse(row.last_updated);
    if (!id || counts.get(`${symbol}:${clean(row.name)}`) !== 1 || clean(row.name) !== assetNames.get(symbol) ||
        !Number.isFinite(updated) || updated > now + 90000 || now - updated > 2 * 3600000 ||
        !(Number(row.rank) > 0 && Number(row.rank) <= 250) ||
        !(Number(quote?.market_cap) >= 500000000 && Number(quote?.volume_24h) >= 25000000) ||
        !Number.isFinite(quote?.percent_change_24h)) return [];
    return [{id,symbol:symbol.toLowerCase(),name:row.name,market_cap:Number(quote.market_cap),
      total_volume:Number(quote.volume_24h),price_change_percentage_24h:Number(quote.percent_change_24h),observedAt:updated}];
  });
  if (!coins.some(c => c.id === 'bitcoin') || coins.length < 10) throw Error('coinpaprika_coverage_insufficient');
  return coins;
}
