// Explicit identity mapping prevents symbol collisions and excludes memes/stablecoins.
export const MAX_SPREAD_RATE = 0.0025;
export const COIN_IDS = Object.freeze({
  bitcoin:'BTC', ethereum:'ETH', solana:'SOL', chainlink:'LINK', cardano:'ADA',
  'avalanche-2':'AVAX', polkadot:'DOT', litecoin:'LTC', uniswap:'UNI',
  aave:'AAVE', sui:'SUI', near:'NEAR', 'internet-computer':'ICP', stellar:'XLM',
  'bitcoin-cash':'BCH', 'ethereum-classic':'ETC', cosmos:'ATOM', filecoin:'FIL',
  arbitrum:'ARB', optimism:'OP', 'the-graph':'GRT', injective:'INJ',
  'render-token':'RENDER', 'hedera-hashgraph':'HBAR', algorand:'ALGO',
  'fetch-ai':'FET', 'immutable-x':'IMX', 'lido-dao':'LDO', 'polygon-ecosystem-token':'POL'
});

export const PROTECTED = new Set(['XRP', 'ONDO']);
export const EXCLUDED_CATEGORY = /meme|stablecoin|wrapped|leveraged|tokenized stock|synthetic|liquid staking|liquid restaking/i;
const cleanName = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export function verifiedIdentity(coin, assets, metadata, now) {
  const symbol = String(coin.symbol || '').toUpperCase();
  if (!/^[A-Z0-9]{2,15}$/.test(symbol) || PROTECTED.has(symbol)) return false;
  const asset = assets.filter(a => a.symbol === symbol);
  if (asset.length !== 1) return false;
  if (COIN_IDS[coin.id] === symbol) return true;
  const info = metadata[coin.id];
  return Boolean(info && info.checkedAt <= now && now - info.checkedAt < 7 * 86400000 && info.id === coin.id &&
    info.symbol === symbol && cleanName(asset[0].name) === cleanName(coin.name) &&
    cleanName(info.name) === cleanName(coin.name) && info.categories?.length &&
    !info.categories.some(c => EXCLUDED_CATEGORY.test(c)));
}
export function discoverUniverse({ coins = [], markets = [], assets = [], metadata = {}, quotes = {}, now }) {
  const eligibleIds = [], decisions = [];
  const counts = {};
  for (const coin of coins) counts[String(coin.symbol).toUpperCase()] = (counts[String(coin.symbol).toUpperCase()] || 0) + 1;
  for (const coin of coins) {
    const symbol = String(coin.symbol).toUpperCase();
    const market = markets.find(m => m.market === `${symbol}-EUR` && m.base === symbol && m.quote === 'EUR');
    if (!market) continue;
    const q = quotes[symbol];
    const reasons = [];
    if (PROTECTED.has(symbol)) reasons.push('protected_holding');
    if (market.status !== 'trading') reasons.push('market_not_trading');
    if (counts[symbol] !== 1 || !verifiedIdentity(coin, assets, metadata, now)) reasons.push('identity_or_category_unverified');
    if (!(coin.market_cap >= 500000000 && coin.total_volume >= 25000000)) reasons.push('global_liquidity');
    if (!q || !(q.ask >= q.bid && q.bid > 0) || (q.ask-q.bid)/q.ask > MAX_SPREAD_RATE) reasons.push('spread_or_quote');
    if (!(q?.volumeQuote >= 100000)) reasons.push('eur_volume');
    decisions.push({ id: coin.id, symbol, reasons });
    if (!reasons.length) eligibleIds.push(coin.id);
  }
  return { eligibleIds, decisions, activeEurMarkets: markets.filter(m => m.quote === 'EUR' && m.status === 'trading').length,
    coveredCoins: coins.length, matchedCoins: decisions.length, eligibleCount: eligibleIds.length,
    limits: 'CoinGecko top 250; gecontroleerde identiteit en categorie; maximaal 12 volledige kandidaatonderzoeken per scan' };
}
