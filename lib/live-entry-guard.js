// Extra poort vóór een nieuwe echte instap: orderboekdiepte en slippage,
// databetrouwbaarheid, verwachte waarde na kosten en de volatiliteitsrem.
// Een blokkade hier stopt alleen de nieuwe instap (status skipped); open
// posities en verkopen blijven altijd mogelijk.
import { readOrderBook } from './bitvavo-order.js';
import { depthCheck, maxSlippagePct } from './depth-check.js';
import { expectedValueForLiveEntry } from './expected-value.js';
import { dataTrustBlockers, dataTrustWarnings, trustForMarket } from './data-trust.js';
import { volatilityState } from './volatility-brake.js';

// Diepte- en slippagecontrole vóór een order. Het openbare orderboek vraagt
// geen sleutels. Standaard is diepte verplicht: een leesfout of ontbrekend
// orderboek blokkeert een koop. Alleen LIVE_DEPTH_REQUIRED=0 maakt dit
// optioneel voor een eigenaar die dat bewust wil.
export function depthRequired(env = {}) {
  const raw = String(env?.LIVE_DEPTH_REQUIRED ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

export async function preTradeDepth({ marketId, side, amount, amountQuote, env, fetcher, now }) {
  const required = depthRequired(env);
  try {
    const raw = await readOrderBook({ market: marketId, fetcher });
    const result = depthCheck({ book: raw, side, amount, amountQuote, maxSlippagePct: maxSlippagePct(env) });
    return { ...result, checked: true, required, at: now };
  } catch (error) {
    return { ok: !required, available: false, checked: false, required, reason: 'book_unavailable',
      error: String(error?.message || 'book_unavailable').slice(0, 120), at: now };
  }
}

// Controle vóór de kooporder. Blokkades (datapoort, negatieve verwachte
// waarde, of een actieve volatiliteitsrem in live) geven status skipped en
// zetten de livehandel niet uit; waarschuwingen worden alleen gelogd.
export function liveEntryGuard({ state, position, market = null, symbol = null, allocation = null, env = process.env, now = Date.now() } = {}) {
  const clean = String(symbol || position?.symbol || '').toUpperCase();
  const trust = trustForMarket(market || {}, clean, now);
  const blockers = [...dataTrustBlockers(trust)];
  const warnings = [...dataTrustWarnings(trust)];
  const expectedValue = expectedValueForLiveEntry({ state, position, orderEur: allocation });
  if (expectedValue.blocker) blockers.push(expectedValue.blocker);
  else if (expectedValue.verdict === 'onvoldoende_data') {
    warnings.push({ code: 'expected_value_unproven', message: expectedValue.note });
  }
  const tracked = market?.tracked?.[clean] || {};
  const candles = tracked.candles || tracked.fiveMinute?.candles || [];
  const btcCandles = market?.tracked?.BTC?.candles || market?.tracked?.BTC?.fiveMinute?.candles || [];
  const volatility = volatilityState({ candles, btcCandles, env });
  if (volatility.spike) {
    const entry = { code: 'volatility_spike', message: `Volatiliteitsrem: ${volatility.reasons.join(', ')}.` };
    if (volatility.liveEnabled) blockers.push({ ...entry, message: `${entry.message} Nieuwe instappen wachten.` });
    else warnings.push({ ...entry, message: `${entry.message} De rem staat nog in papierproef; live blokkeert nog niet.` });
  }
  return { symbol: clean, blockers, warnings, trust, expectedValue, volatility };
}
