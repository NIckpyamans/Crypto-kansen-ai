import { checkPendingEntry, ENTRY_RULE_VERSION } from "./paper-entry-rules.js";
import { quoteEconomics } from "./analyzer.js";
import { trustForMarket } from "./data-trust.js";
import { MIN_NET_PROFIT_EUR } from "./config.js";
import { recordEntryBlockers } from "./entry-blockers.js";
import { updateBlockerOutcomes } from "./blocker-outcomes.js";
import { finishTrial, observe, publish, startTrial } from "./paper.js";
import { attachTradeReviews, resolveReviewOutcomes } from "./bot-review.js";
import { buildEntryGuard } from "./entry-guard.js";
import { governorFromEnv, ledgerGovernor } from "./risk-rules.js";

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
  const ruleValid = !state.position && state.pending?.entryRule
    ? checkPendingEntry(state.pending.entryRule, candidate, quote, now) : true;
  let checkedValidity = valid;
  if (entryUnready) checkedValidity = undefined;
  else if (entryRejected || valid === false || ruleValid === false) checkedValidity = false;
  else if (ruleValid !== true) checkedValidity = undefined;
  return observe(state, { ...quote, valid: checkedValidity, evidence: {regime:market.regime,fiveMinute:candidate?.technical?.fiveMinute,fifteenMinute:candidate?.technical?.fifteenMinute} }, now);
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
    ...(candidate.entryRule ? { entryRule: candidate.entryRule } : {}),
    rationale: "Gesloten 5m/15m-candles met steun vanuit 1u/4u/1d, uitbraak/retest bevestigd en volume minstens 1,5× de vergelijkingsperiode.",
    sourceAt: Number(candidate.quote?.at) || now
  };
}

export function advancePaperTrial(input, market, now = Date.now(), { blockerCandles = null, observations = true, allowEntries = true } = {}) {
  const previousEvents = Array.isArray(input.events) ? input.events : [];
  let state = input.awaitingScheduler ? structuredClone(input) : startTrial(input, now);
  if (state.endsAt && now >= state.endsAt && state.position) {
    const quote = market.quotes[state.position.symbol];
    if (quote) state = observe(state, { ...quote, valid: false }, now);
  } else {
    state = observeTracked(state, market, now);
  }
  let publishedNow = false, publishFailed = false;
  // Dezelfde dag- en totaalverliesgrens die RISK op de desk toont, geldt ook
  // hier voordat een nieuwe fictieve instap wordt gepubliceerd. De spaarstand
  // blokkeert alleen nieuwe instappen; bestaande posities worden hierboven
  // altijd op stop, doel en looptijd gecontroleerd.
  const governor = allowEntries ? ledgerGovernor(state, governorFromEnv(), now) : null;
  if (allowEntries && governor?.allowed !== false && market.regime !== "unknown" && (market.health?.entryReady ?? market.health?.ok) !== false && !state.awaitingScheduler && state.cadence?.ready !== false && !state.paused && (!state.endsAt || now < state.endsAt) && !state.pending && !state.position) {
    let candidate = null;
    for (const item of market.candidates || []) {
      if (!item.confirmed || !item.quote) continue;
      if (trustForMarket(market, item.symbol, now).status === "block") continue;
      if (market.entryPolicyVersion === ENTRY_RULE_VERSION &&
        !(item.entryRule?.action === 'allow' && quoteEconomics(item.quote, state.cash)?.net >= MIN_NET_PROFIT_EUR)) continue;
      const guard = buildEntryGuard({ ledger: state, candidate: { symbol: item.symbol, allocation: state.cash },
        market, now, singleAsset: true });
      state.entryGuard = { ...guard, candidate: item.symbol, at: now };
      if (!guard.allowed) continue;
      candidate = item;
      break;
    }
    if (candidate) {
      try {
        state = publish(state, signalFor(candidate, now, state.cash), now, market.universe ? new Set(market.universe.decisions.filter(d => !d.reasons.length).map(d => d.symbol)) : undefined);
        publishedNow = true;
      } catch (error) {
        publishFailed = true;
        const quote = candidate.quote;
        const reference = quote && [quote.bid, quote.ask, quote.at].every(Number.isFinite)
          ? { bid: quote.bid, ask: quote.ask, at: quote.at } : null;
        state.events.push({ type: "signal-rejected", at: now, symbol: candidate.symbol, reason: error.message, ...(reference ? { quote: reference } : {}) });
      }
    }
  }
  if (observations) {
    state.entryBlockerStats = recordEntryBlockers(state.entryBlockerStats, market, state, { now, published: publishedNow, publishFailed });
    state.blockerOutcomes = updateBlockerOutcomes(state.blockerOutcomes, { market, state, now,
      published: publishedNow, publishFailed, blockerCandles }).blockerOutcomes;
  }
  const finished = finishTrial(state, now);
  attachTradeReviews(previousEvents, finished.events, market, finished, now);
  resolveReviewOutcomes(finished.events, market, now);
  return finished;
}


