// Compact bot review attached to a paper trade event at the moment it happens.
// Only bots that the paperbot actually consulted are listed; WHALE and SIGNAL
// are not part of the paper entry rules and are named as not evaluated.
// Later outcomes are linked to the stored review: closing trades carry their
// realised net result and rejected signals get one 4-hour price check.
import { EXECUTION_COST_RATE } from "./config.js";

const NAMES = Object.freeze({
  chief: "CHIEF", scout: "SCOUT", sniper: "SNIPER", risk: "RISK", rug: "RUG", shill: "SHILL", exit: "EXIT"
});
const REVIEW_TYPES = new Set(["published", "opened", "closed", "expired", "invalidated", "cancelled", "signal-rejected"]);
const EXIT_REASONS = Object.freeze({
  stop: "harde stop geraakt", target: "winstdoel bereikt", timeout: "72-uurslimiet bereikt", "trend-break": "trend gebroken"
});
const CLOSE_REASONS = Object.freeze({
  expired: "koopzone verlopen", invalidated: "koopzone ongeldig", cancelled: "koopzone geannuleerd"
});
export const REVIEW_OUTCOME_HORIZON_MS = 4 * 3600000;
export const REVIEW_OUTCOME_LATE_MS = 60 * 60 * 1000;
export const REVIEW_OUTCOME_EXPIRE_MS = 8 * 24 * 3600000;
const OUTCOME_BOTS = Object.freeze([
  ["chief", "CHIEF"], ["scout", "SCOUT"], ["sniper", "SNIPER"],
  ["rug", "RUG"], ["shill", "SHILL"], ["risk", "RISK"]
]);
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits || 0 : null;

export function isReviewedTradeEvent(type) { return REVIEW_TYPES.has(type); }

function merge(list) {
  const byId = new Map();
  for (const item of list) {
    if (!item?.id || !item.reason) continue;
    const existing = byId.get(item.id);
    if (existing) { if (!existing.reason.includes(item.reason)) existing.reason += ` · ${item.reason}`; }
    else byId.set(item.id, { id: item.id, name: NAMES[item.id] || item.id.toUpperCase(), reason: item.reason });
  }
  return [...byId.values()];
}

function frameTrend(frame) {
  if (!frame?.available) return { available: false, trend: false, aboveEma20: false, bullish: false, rsi: null };
  return {
    available: true,
    trend: frame.close > frame.ema20 && frame.ema20 > frame.ema50,
    aboveEma20: frame.close > frame.ema20,
    bullish: frame.bullish === true,
    rsi: Number.isFinite(frame.rsi) ? Math.round(frame.rsi * 10) / 10 : null
  };
}

// A snapshot for one event. Earlier outcomes are reused for open/close events,
// so the stored review keeps the entry-time supporters and adds the exit rule.
export function buildBotReview({ eventType = "published", symbol = null, reason = null, candidate = null,
  market = {}, state = {}, previous = null, at = Date.now() } = {}) {
  candidate ||= (market?.candidates || []).find((item) => item.symbol === symbol) || null;
  const supporters = [];
  const blockers = [];
  const addSupport = (id, text) => supporters.push({ id, reason: text });
  const addBlock = (id, text) => blockers.push({ id, reason: text });

  // Opening a pending entry does not re-run the entry rules. Keep the published
  // review so a later scan without full candidate data cannot drop supporters.
  if (eventType === "opened" && previous) {
    for (const item of previous.supporters || []) addSupport(item.id, item.reason);
    for (const item of previous.blockers || []) addBlock(item.id, item.reason);
    return finish({ eventType, symbol, at, supporters, blockers });
  }

  if (["closed", "expired", "invalidated", "cancelled"].includes(eventType)) {
    for (const item of previous?.supporters || []) addSupport(item.id, item.reason);
    for (const item of previous?.blockers || []) addBlock(item.id, item.reason);
    const label = eventType === "closed"
      ? `uitstapregel: ${EXIT_REASONS[reason] || reason || "gesloten"}`
      : CLOSE_REASONS[eventType] || eventType;
    addSupport("exit", label);
    return finish({ eventType, symbol, at, supporters, blockers });
  }

  const regime = market?.regime;
  if (regime === "risk-off" || regime === "unknown") addBlock("chief", `marktregime ${regime === "unknown" ? "onbekend" : "risk-off"}`);
  else if (regime) addSupport("chief", `marktregime ${regime === "risk-on" ? "risk-on" : "neutraal"}`);

  if (candidate?.verticalMove === true) addBlock("shill", "verticale sprong vanaf 8%");
  else if (candidate?.verticalMove === false) addSupport("shill", "geen verticale sprong");

  if (candidate?.momentumAligned === true) addSupport("scout", "momentum binnen het venster");
  else if (candidate?.momentumAligned === false) addBlock("scout", "momentum niet in lijn");

  const technical = candidate?.technical || market?.tracked?.[symbol]?.technical || null;
  if (technical?.available) {
    const missing = [];
    if (!technical.aligned) missing.push("tijdframes niet uitgelijnd");
    if (!technical.structure) missing.push("geen uitbraak of retest");
    if (!technical.volumeConfirmed) missing.push("volume onder 1,5× gemiddelde");
    if (missing.length) addBlock("sniper", missing.join(", "));
    else addSupport("sniper", "trend, structuur en volume bevestigd");
  } else if (technical) addBlock("sniper", "onvoldoende kaarsen");

  const external = candidate?.externalCheck || market?.tracked?.[symbol]?.externalCheck || null;
  if (external) {
    if (external.status === "divergent") addBlock("rug", "Kraken wijkt af");
    else addSupport("rug", "geen koersafwijking met Kraken");
  }

  if (candidate?.entryRule) {
    if (candidate.entryRule.action === "allow") addSupport("risk", `instapregel: ${candidate.entryRule.reason || "toegestaan"}`);
    else addBlock("risk", `instapregel: ${candidate.entryRule.reason || candidate.entryRule.action}`);
  }
  if (candidate?.plan?.valid === true) addSupport("risk", "risico en netto opbrengst binnen grens");
  else if (candidate?.plan?.valid === false) addBlock("risk", "risico of netto opbrengst niet binnen grens");
  if (state?.paused) addBlock("risk", "paperproef staat gepauzeerd");
  if (eventType === "signal-rejected" && reason) addBlock("risk", `signaal afgewezen: ${reason}`);

  if (!supporters.length && !blockers.length) addSupport("journal", "papierregel bevestigd");
  return finish({ eventType, symbol, at, supporters, blockers });
}

function finish({ eventType, symbol, at, supporters, blockers }) {
  const cleanSymbol = symbol ? String(symbol).toUpperCase() : null;
  const blocked = merge(blockers);
  const blockedIds = new Set(blocked.map((bot) => bot.id));
  return {
    version: 1, eventType, symbol: cleanSymbol, at,
    supporters: merge(supporters).filter((bot) => !blockedIds.has(bot.id)), blockers: blocked,
    notEvaluated: ["WHALE", "SIGNAL"]
  };
}

export function attachTradeReviews(previousEvents = [], events = [], market = {}, state = {}, now = Date.now()) {
  const start = Array.isArray(previousEvents) ? previousEvents.length : 0;
  if (!Array.isArray(events)) return;
  for (let index = start; index < events.length; index++) {
    const event = events[index];
    if (!event || !isReviewedTradeEvent(event.type) || event.botReview) continue;
    const symbol = String(event.symbol || event.signal?.symbol || "").toUpperCase() || null;
    let previous = null;
    for (let back = index - 1; back >= 0; back--) {
      const prior = events[back];
      if (prior?.botReview && prior.botReview.symbol === symbol) { previous = prior.botReview; break; }
    }
    const candidate = (market?.candidates || []).find((item) => item.symbol === symbol) || null;
    event.botReview = buildBotReview({
      eventType: event.type, symbol, reason: event.reason || null, candidate, market, state, previous,
      at: Number.isFinite(event.at) ? event.at : now
    });
  }
}

function eventSymbol(event) {
  return String(event?.symbol || event?.signal?.symbol || event?.botReview?.symbol || "").toUpperCase();
}

function referenceQuote(event) {
  const quote = event?.quote;
  if (!quote) return null;
  const bid = Number(quote.bid), ask = Number(quote.ask);
  return Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask >= bid ? { bid, ask } : null;
}

function freshQuote(quote, now) {
  if (!quote) return null;
  const at = Number(quote.at), bid = Number(quote.bid), ask = Number(quote.ask);
  if (!Number.isFinite(at) || at > now || now - at > 5 * 60 * 1000) return null;
  return bid > 0 && ask >= bid ? { bid, ask } : null;
}

function verdictForNet(net) {
  return net > 0.000001 ? "win" : net < -0.000001 ? "loss" : "flat";
}

// Rejected signals never become paper trades. Their blockers are checked once
// against the market 4 hours later, with the same 0.25% per side cost and the
// observed bid/ask spread. The paper engine stores this outcome in the ledger.
export function resolveReviewOutcomes(events = [], market = {}, now = Date.now()) {
  let changed = false;
  const quotes = market?.quotes || {};
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || event.type !== "signal-rejected" || !event.botReview || event.botReview.outcome || !event.botReview.blockers?.length) continue;
    const reference = referenceQuote(event);
    if (!reference) continue;
    const at = Number(event.at), dueAt = at + REVIEW_OUTCOME_HORIZON_MS;
    if (!Number.isFinite(at) || now < dueAt) continue;
    const quote = freshQuote(quotes[eventSymbol(event)], now);
    if (!quote) {
      if (now - dueAt >= REVIEW_OUTCOME_EXPIRE_MS) {
        event.botReview.outcome = { status: "unavailable", dueAt, evaluatedAt: now };
        changed = true;
      }
      continue;
    }
    if (now - dueAt > REVIEW_OUTCOME_LATE_MS) {
      event.botReview.outcome = { status: "unavailable", dueAt, evaluatedAt: now };
      changed = true;
      continue;
    }
    const fee = EXECUTION_COST_RATE;
    const netReturnPct = ((quote.bid * (1 - fee)) / (reference.ask * (1 + fee)) - 1) * 100;
    event.botReview.outcome = {
      status: "rejected-check", dueAt, evaluatedAt: now, horizonMs: REVIEW_OUTCOME_HORIZON_MS,
      entryAsk: round(reference.ask, 8), exitBid: round(quote.bid, 8),
      netReturnPct: round(netReturnPct, 2), verdict: verdictForNet(netReturnPct)
    };
    changed = true;
  }
  return changed;
}

// Link every reviewed lifecycle event to the outcome of its paper trade.
// Events without a stored review stay out of the map and are never invented.
export function linkReviewOutcomes(events = []) {
  const result = new Map();
  let active = [], activeSymbol = null;
  const noTrade = (event) => ({ status: "no-trade", verdict: null, net: null, reason: event.reason || event.type, at: Number.isFinite(event.at) ? event.at : null });
  for (const event of Array.isArray(events) ? events : []) {
    if (!event) continue;
    const review = event.botReview;
    if (event.type === "signal-rejected") {
      if (!review) continue;
      const stored = review.outcome;
      if (stored?.status === "rejected-check") result.set(event, { status: "rejected-check", verdict: stored.verdict,
        net: null, netReturnPct: stored.netReturnPct ?? null, horizonMs: stored.horizonMs || REVIEW_OUTCOME_HORIZON_MS,
        at: stored.evaluatedAt ?? null, reason: review.blockers?.[0]?.reason || null });
      else if (stored?.status === "unavailable") result.set(event, { status: "unavailable", verdict: null, net: null, at: stored.evaluatedAt ?? null });
      else result.set(event, { status: referenceQuote(event) ? "rejected-pending" : "rejected-uncheckable", verdict: null, net: null });
      continue;
    }
    if (!review) continue;
    const symbol = eventSymbol(event);
    if (event.type === "published") { active = [event]; activeSymbol = symbol; continue; }
    if (event.type === "opened") {
      if (activeSymbol !== symbol) { active = []; activeSymbol = symbol; }
      active.push(event);
      continue;
    }
    if (event.type === "closed") {
      if (activeSymbol !== symbol) active = [];
      active.push(event);
      const net = Number(event.net);
      const outcome = Number.isFinite(net)
        ? { status: "closed", verdict: verdictForNet(net), net, reason: event.reason || null, at: Number.isFinite(event.at) ? event.at : null }
        : noTrade(event);
      for (const item of active) result.set(item, outcome);
      active = []; activeSymbol = null;
      continue;
    }
    if (["expired", "invalidated", "cancelled"].includes(event.type)) {
      if (activeSymbol !== symbol) active = [];
      active.push(event);
      const outcome = noTrade(event);
      for (const item of active) result.set(item, outcome);
      active = []; activeSymbol = null;
    }
  }
  return result;
}

// Per bot: how often its support or its objection was right when the trade or
// rejected signal later resolved. EXIT closes trades and is not a prediction.
export function summarizeReviewOutcomes(events = []) {
  const list = Array.isArray(events) ? events : [];
  const outcomes = linkReviewOutcomes(list);
  const bots = new Map(OUTCOME_BOTS.map(([id, name]) => [id, { id, name,
    supported: { n: 0, right: 0, wrong: 0, neutral: 0 }, blocked: { n: 0, right: 0, wrong: 0, neutral: 0 } }]));
  const counts = { closed: 0, rejected: 0, rejectedPending: 0, rejectedUncheckable: 0, noTrade: 0 };
  const add = (entry, side, verdict) => {
    const bucket = entry[side];
    bucket.n += 1;
    if (verdict !== "win" && verdict !== "loss") { bucket.neutral += 1; return; }
    const right = side === "supported" ? verdict === "win" : verdict === "loss";
    if (right) bucket.right += 1; else bucket.wrong += 1;
  };
  const scoreStances = (event, verdict) => {
    for (const [key, side] of [["supporters", "supported"], ["blockers", "blocked"]]) {
      for (const bot of event.botReview[key] || []) {
        if (bot.id === "exit") continue;
        const entry = bots.get(bot.id);
        if (entry) add(entry, side, verdict);
      }
    }
  };
  for (const event of list) {
    if (!event?.botReview) continue;
    const outcome = outcomes.get(event);
    if (event.type === "closed" && outcome?.status === "closed") {
      counts.closed += 1;
      scoreStances(event, outcome.verdict);
    } else if (event.type === "signal-rejected") {
      if (outcome?.status === "rejected-check") { counts.rejected += 1; scoreStances(event, outcome.verdict); }
      else if (outcome?.status === "rejected-pending") counts.rejectedPending += 1;
      else if (outcome?.status === "rejected-uncheckable") counts.rejectedUncheckable += 1;
    } else if (["expired", "invalidated", "cancelled"].includes(event.type) && outcome?.status === "no-trade") {
      counts.noTrade += 1;
    }
  }
  return { version: 1, horizonMs: REVIEW_OUTCOME_HORIZON_MS, costRate: EXECUTION_COST_RATE, counts, bots: [...bots.values()] };
}

// Score any list of already resolved trades or reviews with the same bot rules
// as the paperbot review. Used for the proefportfolio's, kept separate from the
// official paperbot scores so the two never mix.
export function summarizeReviewEntries(entries = []) {
  const bots = new Map(OUTCOME_BOTS.map(([id, name]) => [id, { id, name,
    supported: { n: 0, right: 0, wrong: 0, neutral: 0 }, blocked: { n: 0, right: 0, wrong: 0, neutral: 0 } }]));
  let closed = 0;
  for (const entry of Array.isArray(entries) ? entries : []) {
    const review = entry?.review;
    const verdict = entry?.verdict;
    if (!review || !["win", "loss", "flat"].includes(verdict)) continue;
    closed += 1;
    for (const [key, side] of [["supporters", "supported"], ["blockers", "blocked"]]) {
      for (const bot of review[key] || []) {
        if (bot.id === "exit") continue;
        const bucket = bots.get(bot.id)?.[side];
        if (!bucket) continue;
        bucket.n += 1;
        if (verdict !== "win" && verdict !== "loss") { bucket.neutral += 1; continue; }
        const right = side === "supported" ? verdict === "win" : verdict === "loss";
        if (right) bucket.right += 1; else bucket.wrong += 1;
      }
    }
  }
  return { version: 1, counts: { closed }, bots: [...bots.values()] };
}

export { frameTrend, CLOSE_REASONS };
