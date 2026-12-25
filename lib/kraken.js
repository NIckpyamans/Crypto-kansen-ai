import { publicFetch } from './public-http.js';
export async function krakenTickers() {
  const d = await publicFetch('https://api.kraken.com/0/public/Ticker');
  if (d.error?.length || !d.result) throw Error('kraken_ticker_unavailable');
  return d.result;
}
export async function krakenPairs() {
  const d = await publicFetch('https://api.kraken.com/0/public/AssetPairs');
  if (d.error?.length || !d.result) throw Error('kraken_pairs_unavailable');
  return d.result;
}
// Ruwe bied/laatprijs van één EUR-paar, gebruikt voor bevestiging van een
// stop- of doelprikkel in de minuutcontrole.
export function krakenQuoteFor(symbol, pairs, tickers) {
  const alias = s => s === 'XBT' ? 'BTC' : s === 'XDG' ? 'DOGE' : s;
  const clean = String(symbol || '').toUpperCase();
  const matches = Object.entries(pairs || {}).filter(([, p]) => {
    const [base, currency] = String(p?.wsname || '').split('/');
    return alias(base) === clean && currency === 'EUR' && p?.status === 'online';
  });
  if (matches.length !== 1) return null;
  const [key, pair] = matches[0];
  const ticker = tickers?.[key] || tickers?.[pair.altname];
  const bid = Number(ticker?.b?.[0]), ask = Number(ticker?.a?.[0]);
  if (!(bid > 0 && ask >= bid)) return null;
  return { symbol: clean, bid, ask, mid: (bid + ask) / 2, source: 'Kraken', pair: pair.wsname };
}
export function compareKraken(symbol, quote, pairs, tickers, now) {
  const alias = s => s === 'XBT' ? 'BTC' : s === 'XDG' ? 'DOGE' : s;
  const matches = Object.entries(pairs || {}).filter(([,p]) => {
    const [base, currency] = String(p.wsname || '').split('/');
    return alias(base) === symbol && currency === 'EUR' && p.status === 'online';
  });
  if (matches.length !== 1) return {status:'not_covered',source:'Kraken',checkedAt:now};
  const [key, pair] = matches[0], ticker = tickers?.[key] || tickers?.[pair.altname];
  const bid=Number(ticker?.b?.[0]), ask=Number(ticker?.a?.[0]);
  if (!(bid>0 && ask>=bid) || !quote) return {status:'unavailable',source:'Kraken',checkedAt:now};
  const midpoint=(ask+bid)/2, bitvavoMid=(quote.bid+quote.ask)/2;
  const differencePercent=(midpoint/bitvavoMid-1)*100;
  return {status:Math.abs(differencePercent)>2?'divergent':'consistent',source:'Kraken',pair:pair.wsname,
    referenceMidpoint:midpoint,differencePercent,checkedAt:now,timestampKind:'retrieval_time',executionPrice:false};
}
