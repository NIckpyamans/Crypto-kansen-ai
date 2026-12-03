import { finishTrial, observe, publish, startTrial } from "./paper.js";

function quoteValidity(candidate) {
  if (!candidate?.technical?.available) return undefined;
  return candidate.technical.fiveMinute?.bullish === true && candidate.technical.fifteenMinute?.bullish === true;
}

function observeTracked(state, market, now) {
  const symbol = state.position?.symbol || state.pending?.symbol;
  if (!symbol) return state;
  const quote = market.quotes[symbol];
  if (!quote) return state.pending && now >= state.pending.expiresAt ? observe(state, null, now) : state;
  const candidate = market.tracked?.[symbol] || market.candidates.find((item) => item.symbol === symbol);
  const valid = market.regime === "risk-off" ? false : market.regime === "unknown" ? undefined : quoteValidity(candidate);
  const entryUnready = !state.position && (state.awaitingScheduler || state.cadence?.ready === false ||
    (market.health?.entryReady ?? market.health?.ok) === false);
  const entryRejected = !state.position && !entryUnready &&
    (candidate?.eligible === false || candidate?.externalCheck?.status === "divergent");
  return observe(state, { ...quote, valid: entryUnready ? undefined : entryRejected ? false : valid, evidence: {regime:market.regime,fiveMinute:candidate?.technical?.fiveMinute,fifteenMinute:candidate?.technical?.fifteenMinute} }, now);
}

function signalFor(candidate, now, cash) {
  const entry = candidate.quote.ask * 1.003;
  return {
    symbol: candidate.symbol,
    entry,
    entryLow: entry * 0.996,
    stop: entry * 0.991,
    target: entry * 1.05,
    allocation: cash,
    expiresAt: now + 30 * 60000,
    confirmed: true,
    rationale: "Gesloten 5m/15m-candles met steun vanuit 1u/4u/1d, uitbraak/retest bevestigd en volume minstens 1,5× de vergelijkingsperiode.",
    sourceAt: Number(candidate.quote?.at) || now
  };
}

export function advancePaperTrial(input, market, now = Date.now()) {
  let state = input.awaitingScheduler ? structuredClone(input) : startTrial(input, now);
  if (state.endsAt && now >= state.endsAt && state.position) {
    const quote = market.quotes[state.position.symbol];
    if (quote) state = observe(state, { ...quote, valid: false }, now);
  } else {
    state = observeTracked(state, market, now);
  }
  if (market.regime !== "unknown" && (market.health?.entryReady ?? market.health?.ok) !== false && !state.awaitingScheduler && state.cadence?.ready !== false && !state.paused && (!state.endsAt || now < state.endsAt) && !state.pending && !state.position) {
    const candidate = market.candidates.find((item) => item.confirmed && item.quote);
    if (candidate) {
      try { state = publish(state, signalFor(candidate, now, state.cash), now, market.universe ? new Set(market.universe.decisions.filter(d => !d.reasons.length).map(d => d.symbol)) : undefined); }
      catch (error) {
        state.events.push({ type: "signal-rejected", at: now, symbol: candidate.symbol, reason: error.message });
      }
    }
  }
  return finishTrial(state, now);
}


