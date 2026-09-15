import { finishTrial, observe, publish, startTrial } from "./paper.js";

function quoteValidity(candidate) {
  if (!candidate?.technical?.available) return undefined;
  return candidate.technical.oneHour?.bullish === true && candidate.technical.fourHour?.bullish === true;
}

function observeTracked(state, market, now) {
  const symbol = state.position?.symbol || state.pending?.symbol;
  if (!symbol) return state;
  const quote = market.quotes[symbol];
  if (!quote) return state;
  const candidate = market.tracked?.[symbol] || market.candidates.find((item) => item.symbol === symbol);
  const valid = market.regime === "risk-off" ? false : market.regime === "unknown" ? undefined : quoteValidity(candidate);
  return observe(state, { ...quote, valid }, now);
}

function signalFor(candidate, now, cash) {
  const entry = candidate.quote.ask * 1.003;
  return {
    symbol: candidate.symbol,
    entry,
    entryLow: entry * 0.996,
    stop: entry * 0.991,
    target: entry * 1.05,
    allocation: Math.min(5, cash),
    expiresAt: now + 4 * 3600000,
    confirmed: true,
    rationale: "Gesloten 1u/4u/1d-candles uitgelijnd, uitbraak/retest bevestigd en volume minstens 1,5× de vergelijkingsperiode.",
    sourceAt: Number(candidate.quote?.at) || now
  };
}

export function advancePaperTrial(input, market, now = Date.now()) {
  let state = startTrial(input, now);
  if (state.endsAt && now >= state.endsAt && state.position) {
    const quote = market.quotes[state.position.symbol];
    if (quote) state = observe(state, { ...quote, valid: false }, now);
  } else {
    state = observeTracked(state, market, now);
  }
  if (market.regime !== "unknown" && !state.paused && now < state.endsAt && !state.pending && !state.position) {
    const candidate = market.candidates.find((item) => item.confirmed && item.quote);
    if (candidate) {
      try { state = publish(state, signalFor(candidate, now, state.cash), now); }
      catch (error) {
        state.events.push({ type: "signal-rejected", at: now, symbol: candidate.symbol, reason: error.message });
      }
    }
  }
  return finishTrial(state, now);
}
