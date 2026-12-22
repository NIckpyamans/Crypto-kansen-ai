// Pure paper-trading state machine. No exchange credentials or order execution.
import {
  ALLOWED_SYMBOLS,
  EXECUTION_COST_RATE,
  MAX_RISK_RATE,
  MIN_NET_PROFIT_EUR,
  PAPER_BUDGET_EUR,
  PAPER_TRIAL_DAYS
} from "./config.js";

const hour = 3600000;
const day = 24 * hour;
const fee = EXECUTION_COST_RATE;

export const initialLedger = () => ({
  version: 2,
  mode: "paper",
  cash: PAPER_BUDGET_EUR,
  initialCash: PAPER_BUDGET_EUR,
  realized: 0,
  wins: 0,
  losses: 0,
  paused: false,
  startedAt: null,
  endsAt: null,
  reviewedAt: null,
  pending: null,
  position: null,
  events: []
});

export function startTrial(state, now) {
  const next = structuredClone(state);
  if (!next.startedAt) {
    next.startedAt = now;
    next.endsAt = now + PAPER_TRIAL_DAYS * day;
    next.events.push({ type: "trial-started", at: now, cash: next.cash });
  }
  return next;
}

export function publish(state, signal, now, approvedSymbols = ALLOWED_SYMBOLS) {
  const next = structuredClone(state);
  const { symbol, entry, entryLow = entry * 0.998, stop, target, allocation, expiresAt, confirmed } = signal;
  if (next.paused || next.pending || next.position) throw Error("Proef gepauzeerd of positie/signaal bestaat");
  if (["XRP", "ONDO"].includes(symbol) || !approvedSymbols.has(symbol)) throw Error("Munt niet toegestaan");
  if (![entry, entryLow, stop, target, allocation, expiresAt, now].every(Number.isFinite) || !confirmed ||
      !(stop > 0 && stop < entryLow && entryLow <= entry && target > entry && allocation > 0 && allocation <= next.cash && expiresAt > now && expiresAt <= now + 4 * hour)) {
    throw Error("Ongeldig signaal");
  }
  const units = allocation / (entry * (1 + fee));
  const loss = allocation - units * stop * (1 - fee);
  const profit = units * target * (1 - fee) - allocation;
  if (loss > next.cash * MAX_RISK_RATE + 1e-9 || profit < MIN_NET_PROFIT_EUR || profit / loss < 2) {
    throw Error("Risicolimiet of netto opbrengst onvoldoende");
  }
  next.pending = { ...signal, entryLow, units, publishedAt: now, estimatedLoss: loss, estimatedProfit: profit, netRiskReward: profit / loss };
  next.events.push({ type: "published", at: now, signal: next.pending });
  return next;
}

function clearExpired(state, now) {
  if (state.pending && Number.isFinite(now) && now >= state.pending.expiresAt) {
    const { symbol } = state.pending;
    state.pending = null;
    state.events.push({ type: "expired", at: now, symbol });
  }
}

export function observe(state, quote, now) {
  const next = structuredClone(state);
  clearExpired(next, now);
  if (!quote || !Number.isFinite(now) || !Number.isFinite(quote.at) || quote.at > now || now - quote.at > 90000 ||
      !Number.isFinite(quote.bid) || !Number.isFinite(quote.ask) || quote.bid <= 0 || quote.ask < quote.bid) return next;
  const pending = next.pending;
  if (pending && quote.symbol === pending.symbol && quote.at > pending.publishedAt) {
    if (quote.valid === false || quote.ask <= pending.stop) {
      next.pending = null;
      next.events.push({ type: "invalidated", at: now, symbol: pending.symbol });
    } else if (quote.valid === true && !next.paused && quote.ask >= pending.entryLow && quote.ask <= pending.entry) {
      const fill = quote.ask;
      const units = pending.allocation / (fill * (1 + fee));
      const firstHigh = Number.isFinite(quote.bid) ? Math.max(fill, quote.bid) : fill;
      const firstLow = Number.isFinite(quote.bid) ? Math.min(fill, quote.bid) : fill;
      next.position = { ...pending, entry: fill, units, openedAt: now, openedQuoteAt: quote.at,
        highPrice: firstHigh, lowPrice: firstLow };
      next.cash -= pending.allocation;
      next.pending = null;
      next.events.push({ type: "opened", at: now, symbol: pending.symbol, price: fill, units });
    }
  }
  const position = next.position;
  if (position && quote.symbol === position.symbol && now > position.openedAt &&
      quote.at > (position.openedQuoteAt ?? position.openedAt)) {
    const priorHigh = Number.isFinite(position.highPrice) && position.highPrice > 0 ? position.highPrice : position.entry;
    const priorLow = Number.isFinite(position.lowPrice) && position.lowPrice > 0 ? position.lowPrice : position.entry;
    const highPrice = Math.max(priorHigh, quote.bid), lowPrice = Math.min(priorLow, quote.bid);
    position.highPrice = highPrice;
    position.lowPrice = lowPrice;
    const reason = quote.bid <= position.stop ? "stop" : quote.bid >= position.target ? "target" :
      now - position.openedAt >= 72 * hour ? "timeout" : quote.valid === false ? "trend-break" : null;
    if (reason) {
      const proceeds = position.units * quote.bid * (1 - fee);
      const net = proceeds - position.allocation;
      next.cash += proceeds;
      next.realized += net;
      if (net > 0) next.wins += 1;
      else if (net < 0) next.losses += 1;
      next.events.push({ type: "closed", at: now, symbol: position.symbol, reason, price: quote.bid, net, evidence: quote.evidence || null, entry:position.entry, openedAt:position.openedAt, publishedAt:position.publishedAt, units:position.units, highPrice, lowPrice, entryFee:position.units*position.entry*fee, exitFee:position.units*quote.bid*fee });
      next.position = null;
    }
  }
  return next;
}

export function finishTrial(state, now) {
  const next = structuredClone(state);
  if (!next.endsAt || now < next.endsAt || next.reviewedAt || next.position) return next;
  if (next.pending) {
    next.events.push({ type: "cancelled", at: now, symbol: next.pending.symbol, reason: "trial-ended" });
    next.pending = null;
  }
  next.paused = true;
  next.reviewedAt = now;
  const closed = next.wins + next.losses;
  next.review = {
    closedTrades: closed,
    winRate: closed ? next.wins / closed : null,
    netResult: next.realized,
    endingCash: next.cash,
    liveEligible: false,
    notes: [closed < 3 ? "Te weinig afgesloten trades voor een betrouwbare beoordeling." : "Beoordeel resultaat, drawdown en gemiste signalen voordat livehandel wordt overwogen."]
  };
  next.events.push({ type: "trial-finished", at: now, review: next.review });
  return next;
}


