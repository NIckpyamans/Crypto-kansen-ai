// Proefportfolio's: hypothetical wallets that use the same paper-engine rules
// as the paperbot. Each variant changes only one thing: the entry rule, the
// exit rule or the risk limits. The official paperbot never reads or changes
// this module.
import { assessPaperEntry, checkPendingEntry, entryTechnicalState, ENTRY_RULE_VERSION } from "./paper-entry-rules.js";
import { quoteEconomics } from "./analyzer.js";
import { trustForMarket } from "./data-trust.js";
import { EXECUTION_COST_RATE, MIN_NET_PROFIT_EUR, PAPER_BUDGET_EUR } from "./config.js";
import { observe, publish } from "./paper.js";
import { buildBotReview, summarizeReviewEntries } from "./bot-review.js";
import { SHADOW_EVAL, aggregateExecution, buildEquityCurve, evaluateTrades, maxDaysMs, maxDrawdownPct, summarizeRegimes } from "./shadow-evaluation.js";
import { lossRateFor, volatilityPositionSize } from "./position-sizing.js";

export const SHADOW_STATE_VERSION = 3;
export const SHADOW_PORTFOLIOS = Object.freeze([
  { id: "control", name: "Zelfde als paperbot", engine: "paper", riskPct: 0.02, maxDailyLoss: null, maxTotalLoss: null,
    rule: "Exact dezelfde instap, koopzone, kosten en uitstap als de paperbot." },
  { id: "early", name: "Vroeg instappen", engine: "early", riskPct: 0.02, maxDailyLoss: null, maxTotalLoss: null,
    rule: "Zelfde motor en risico, maar koopt op de basissetup zonder te wachten op de instapregel." },
  { id: "risk-on", name: "Alleen risk-on", engine: "paper", regimeFilter: "risk-on", riskPct: 0.02, maxDailyLoss: null, maxTotalLoss: null,
    rule: "Zelfde motor, maar handelt alleen als CHIEF risk-on ziet." },
  { id: "cautious", name: "Voorzichtig risico", engine: "paper", riskPct: 0.01, maxDailyLoss: 0.01, maxTotalLoss: 0.035,
    rule: "Zelfde instap, met 1% risico per trade, 1% dagstop en 3,5% totaalstop; na 30 trades beoordelen." },
  { id: "half-size", name: "Maximaal 50% inleg", engine: "paper", riskPct: 0.02, maxAllocationPct: 0.5, maxDailyLoss: null, maxTotalLoss: null,
    rule: "Zelfde instap en uitstap, maar zet maximaal 50% van de cash (€25) per trade in." },
  { id: "atr-stop", name: "Stop en grootte op volatiliteit", engine: "paper", riskPct: 0.02, stopMode: "atr", maxDailyLoss: null, maxTotalLoss: null,
    rule: "Zelfde instap, stop op 2× ATR(14) van 5m-kaarsen (0,9%–1,7%), positiegrootte op 2% risico inclusief kosten, doel +5%." },
  { id: "trailing-stop", name: "Meelopende winststop", engine: "paper", riskPct: 0.02, trailPct: 0.008, maxDailyLoss: null, maxTotalLoss: null,
    rule: "Zelfde instap en stop; de stop schuift mee op 0,8% onder de hoogste biedprijs." },
  { id: "trend-hold", name: "Trendbreuk pas na 15 min", engine: "paper", riskPct: 0.02, trendBreakMinHoldMs: 15 * 60000, maxDailyLoss: null, maxTotalLoss: null,
    rule: "Zelfde instap, kosten, stop en doel; een trendbreuk sluit pas na 15 minuten. Stop, doel en 72-uurslimiet blijven altijd actief. Beoordeel na 30–50 trades of 30 dagen met de vaste 95%-band." },
  { id: "no-slow-trend", name: "Zonder 4u/1d-filter", engine: "paper", entryOptions: { requireSlowTrend: false }, riskPct: 0.02, maxDailyLoss: null, maxTotalLoss: null,
    rule: "Zelfde instap, kosten, stop en doel als de paperbot; alleen de trend op 4 uur en 1 dag vervalt. 5m/15m-trend, 1u-trend, uitbraak/terugtest en volume blijven verplicht. Beoordeel na 30–50 trades of 30 dagen met de vaste 95%-band." },
  { id: "no-hour-filter", name: "Zonder 1u-filter", engine: "paper", entryOptions: { requireHour: false }, riskPct: 0.02, maxDailyLoss: null, maxTotalLoss: null,
    rule: "Zelfde instap, kosten, stop en doel als de paperbot; alleen de 1u-trendvoorwaarde vervalt. 5m/15m-trend, 4u/1d-trend, uitbraak/terugtest en volume blijven verplicht. Beoordeel na 30–50 trades of 30 dagen met de vaste 95%-band." },
  { id: "low-volume", name: "Minder volume-eis", engine: "paper", entryOptions: { minRelativeVolume: 1 }, riskPct: 0.02, maxDailyLoss: null, maxTotalLoss: null,
    rule: "Zelfde instap, kosten, stop en doel als de paperbot; alleen de volumegrens gaat van 1,5× naar 1,0× het gemiddelde. Trend en uitbraak/terugtest blijven verplicht. Beoordeel na 30–50 trades of 30 dagen met de vaste 95%-band." }
]);
export const SHADOW_INITIAL_CASH = PAPER_BUDGET_EUR;
export const SHADOW_MAX_TRADES = SHADOW_EVAL.maxTrades;
const FEE = EXECUTION_COST_RATE;
const STOP_PCT = 0.009;
const TARGET_PCT = 0.05;
const BAR = 300000;
const ATR_BARS = 14;
const ATR_MIN = 0.009;
const ATR_MAX = 0.017;
const BLOCK_LABELS = Object.freeze({ "daily-loss": "dagstop geraakt", "total-loss": "totaalstop geraakt" });
const FINISH_LABELS = Object.freeze({ "negative-edge": "gestopt: negatief na kosten", "max-trades": `afgerond: ${SHADOW_EVAL.maxTrades} trades`, "max-days": `afgerond: ${SHADOW_EVAL.maxDays} dagen`, "total-loss": "gestopt: totaalstop" });
const SYMBOL = /^[A-Z0-9]{2,15}$/;
const METRIC_KEYS = ["decisionAt", "decisionAsk", "latencyMs", "decisionToFillPct", "spreadAtDecisionPct", "spreadAtFillPct", "spreadAtExitPct", "holdMs", "feeRate", "lowFeeRate", "stressFeeRate", "allocationPct", "stopRatePct", "riskAtStopEur"];
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const dayKey = (at) => new Date(at).toISOString().slice(0, 10);
const spreadPct = (bid, ask) => isNum(bid) && isNum(ask) && bid > 0 && ask >= bid ? ((ask - bid) / ((ask + bid) / 2)) * 100 : null;
const entryLabel = (id) => SHADOW_PORTFOLIOS.find((def) => def.id === id)?.name || id;

function cleanReview(review) {
  if (!review || typeof review !== "object") return null;
  const side = (list) => (Array.isArray(list) ? list : []).filter((item) => item && typeof item.id === "string" && typeof item.reason === "string")
    .map((item) => ({ id: item.id, name: String(item.name || item.id).toUpperCase(), reason: item.reason.slice(0, 240) }));
  return { version: 1, eventType: String(review.eventType || "published"), symbol: review.symbol ? String(review.symbol).toUpperCase() : null,
    at: Number.isFinite(review.at) ? review.at : null, supporters: side(review.supporters), blockers: side(review.blockers),
    notEvaluated: Array.isArray(review.notEvaluated) ? review.notEvaluated.map(String) : ["WHALE", "SIGNAL"] };
}

function cleanQuote(quote) {
  if (!quote || typeof quote !== "object") return null;
  const bid = Number(quote.bid), ask = Number(quote.ask), at = Number(quote.at);
  return [bid, ask, at].every(Number.isFinite) && bid > 0 && ask >= bid ? { bid, ask, at } : null;
}

function cleanEntryRule(rule) {
  if (!rule || typeof rule !== "object") return null;
  const out = { action: String(rule.action || "wait"), reason: String(rule.reason || "") };
  if (isNum(Number(rule.level)) && Number(rule.level) > 0) out.level = Number(rule.level);
  if (isNum(Number(rule.closedAt))) out.closedAt = Number(rule.closedAt);
  if (isNum(Number(rule.relativeVolume))) out.relativeVolume = Number(rule.relativeVolume);
  return out;
}

function cleanMetrics(metrics) {
  if (!metrics || typeof metrics !== "object") return null;
  const out = {};
  for (const key of METRIC_KEYS) if (isNum(metrics[key])) out[key] = metrics[key];
  return Object.keys(out).length ? out : null;
}

function cleanTrade(trade) {
  if (!trade || typeof trade !== "object" || !SYMBOL.test(String(trade.symbol || ""))) return null;
  const entry = Number(trade.entry), exit = Number(trade.exit), net = Number(trade.net);
  const openedAt = Number(trade.openedAt), closedAt = Number(trade.closedAt);
  if (![entry, exit, openedAt, closedAt].every(Number.isFinite) || !(entry > 0) || !(exit > 0) || !isNum(net)) return null;
  const out = { symbol: String(trade.symbol).toUpperCase(), openedAt, closedAt, entry, exit, net, reason: String(trade.reason || "closed") };
  if (isNum(trade.netLowFee)) out.netLowFee = trade.netLowFee;
  if (isNum(trade.netStressFee)) out.netStressFee = trade.netStressFee;
  if (isNum(trade.fees)) out.fees = trade.fees;
  if (typeof trade.regime === "string") out.regime = trade.regime;
  const review = cleanReview(trade.review); if (review) out.review = review;
  const metrics = cleanMetrics(trade.metrics); if (metrics) out.metrics = metrics;
  return out;
}

function cleanPending(pending) {
  if (!pending || typeof pending !== "object" || !SYMBOL.test(String(pending.symbol || ""))) return null;
  const entry = Number(pending.entry), entryLow = Number(pending.entryLow ?? pending.entry), stop = Number(pending.stop);
  const target = Number(pending.target), allocation = Number(pending.allocation), units = Number(pending.units);
  const expiresAt = Number(pending.expiresAt), publishedAt = Number(pending.publishedAt);
  if (![entry, entryLow, stop, target, allocation, units, expiresAt, publishedAt].every(Number.isFinite) ||
      !(entry > 0 && entryLow > 0 && entryLow <= entry && stop > 0 && stop < entryLow && target > entry && allocation > 0 && units > 0 && expiresAt > publishedAt)) return null;
  const out = { symbol: String(pending.symbol).toUpperCase(), entry, entryLow, stop, target, allocation, units, expiresAt, publishedAt, confirmed: true };
  const rule = cleanEntryRule(pending.entryRule); if (rule) out.entryRule = rule;
  const quote = cleanQuote(pending.entryQuote); if (quote) out.entryQuote = quote;
  const review = cleanReview(pending.review); if (review) out.review = review;
  if (typeof pending.regime === "string") out.regime = pending.regime;
  return out;
}

function cleanPosition(position) {
  if (!position || typeof position !== "object" || !SYMBOL.test(String(position.symbol || ""))) return null;
  const entry = Number(position.entry), stop = Number(position.stop), target = Number(position.target);
  const allocation = Number(position.allocation), units = Number(position.units), openedAt = Number(position.openedAt);
  if (![entry, stop, target, allocation, units, openedAt].every(Number.isFinite) ||
      !(entry > 0 && stop > 0 && stop < target && target > entry && allocation > 0 && units > 0)) return null;
  const out = { symbol: String(position.symbol).toUpperCase(), entry, stop, target, allocation, units, openedAt,
    openedQuoteAt: isNum(position.openedQuoteAt) ? position.openedQuoteAt : openedAt,
    publishedAt: isNum(position.publishedAt) ? position.publishedAt : openedAt };
  if (isNum(position.highWater) && position.highWater > 0) out.highWater = position.highWater;
  const rule = cleanEntryRule(position.entryRule); if (rule) out.entryRule = rule;
  for (const key of ["entryQuote", "fillQuote"]) { const quote = cleanQuote(position[key]); if (quote) out[key] = quote; }
  const review = cleanReview(position.review); if (review) out.review = review;
  if (typeof position.regime === "string") out.regime = position.regime;
  return out;
}

function normalizeItem(source) {
  const src = source && typeof source === "object" ? source : {};
  const initialCash = SHADOW_INITIAL_CASH;
  const wins = Math.max(0, Math.floor(Number(src.wins) || 0));
  const losses = Math.max(0, Math.floor(Number(src.losses) || 0));
  return {
    initialCash, cash: isNum(src.cash) ? src.cash : initialCash,
    realized: isNum(src.realized) ? src.realized : 0,
    wins, losses, tradesCount: Math.max(wins + losses, Math.max(0, Math.floor(Number(src.tradesCount) || 0))),
    pending: cleanPending(src.pending), position: cleanPosition(src.position),
    trades: (Array.isArray(src.trades) ? src.trades : []).map(cleanTrade).filter(Boolean).slice(-SHADOW_MAX_TRADES),
    day: src.day && typeof src.day === "object" && isNum(src.day.net) ? { day: String(src.day.day || ""), net: src.day.net } : null,
    blocked: typeof src.blocked === "string" ? src.blocked : null,
    finishedAt: isNum(src.finishedAt) ? src.finishedAt : null,
    finishReason: typeof src.finishReason === "string" ? src.finishReason : null
  };
}

export function normalizeShadowPortfolios(value = null) {
  const storedItems = value?.version === SHADOW_STATE_VERSION ? Object.values(value.items || {}) : [];
  const amountChanged = storedItems.some((item) => isNum(item?.initialCash) && Math.abs(item.initialCash - SHADOW_INITIAL_CASH) > 1e-9);
  const current = value?.version === SHADOW_STATE_VERSION && !amountChanged;
  const base = { version: SHADOW_STATE_VERSION, since: current && isNum(value.since) ? value.since : null,
    updatedAt: current && isNum(value.updatedAt) ? value.updatedAt : null, items: {} };
  for (const def of SHADOW_PORTFOLIOS) base.items[def.id] = normalizeItem(current ? value.items?.[def.id] : null);
  return base;
}

export function shadowTrackedSymbols(value) {
  const base = normalizeShadowPortfolios(value);
  return [...new Set(Object.values(base.items).flatMap((item) => [item.position?.symbol, item.pending?.symbol]).filter(Boolean))];
}

export function shadowNeedsMarket(value) {
  const base = normalizeShadowPortfolios(value);
  return Object.values(base.items).some((item) => !item.finishedAt && !item.position && !item.pending);
}

const getQuote = (market, symbol) => market?.quotes instanceof Map ? market.quotes.get(symbol) : market?.quotes?.[symbol];
const candidateFor = (market, symbol) => market?.tracked?.[symbol] || (Array.isArray(market?.candidates) ? market.candidates.find((item) => item.symbol === symbol) : null) || null;
const quoteValidity = (candidate) => !candidate?.technical?.available ? undefined :
  candidate.technical.fiveMinute?.bullish === true && candidate.technical.fifteenMinute?.bullish === true;

function lossLimit(def, item, now) {
  if (isNum(def.maxTotalLoss)) {
    const totalLoss = item.initialCash > 0 ? Math.max(0, -item.realized) / item.initialCash : 0;
    if (totalLoss >= def.maxTotalLoss) return "total-loss";
  }
  if (isNum(def.maxDailyLoss)) {
    const dailyNet = item.day?.day === dayKey(now) ? item.day.net : 0;
    const dailyLoss = item.initialCash > 0 ? Math.max(0, -dailyNet) / item.initialCash : 0;
    if (dailyLoss >= def.maxDailyLoss) return "daily-loss";
  }
  return null;
}

function finishReasonFor(item, now, since) {
  if (!isNum(since)) return null;
  const evaluation = evaluateTrades(item.trades);
  if (evaluation.status === "slechter") return "negative-edge";
  if (item.tradesCount >= SHADOW_EVAL.maxTrades) return "max-trades";
  if (now - since >= maxDaysMs()) return "max-days";
  return null;
}

function freshQuote(quote, now) {
  return isNum(quote?.at) && quote.at <= now && now - quote.at <= 90000 &&
    isNum(quote?.bid) && quote.bid > 0 && isNum(quote?.ask) && quote.ask >= quote.bid;
}

function atrRateFor(symbol, market, now) {
  const candles = (market?.tracked?.[symbol]?.candles || [])
    .filter((row) => [row.timestamp, row.open, row.high, row.low, row.close].every(isNum) && row.low > 0 &&
      row.high >= row.low && row.timestamp + BAR <= now)
    .sort((a, b) => a.timestamp - b.timestamp).slice(-(ATR_BARS + 1));
  if (candles.length < ATR_BARS + 1) return null;
  const ranges = [];
  for (let i = 1; i < candles.length; i++) {
    const current = candles[i], previous = candles[i - 1];
    ranges.push(Math.max(current.high - current.low, Math.abs(current.high - previous.close), Math.abs(current.low - previous.close)));
  }
  const atr = ranges.reduce((sum, value) => sum + value, 0) / ranges.length;
  const lastClose = candles.at(-1).close;
  return lastClose > 0 ? atr / lastClose : null;
}

function stopRateFor(def, symbol, market, now) {
  if (def.stopMode !== "atr") return STOP_PCT;
  const rate = atrRateFor(symbol, market, now);
  if (!(rate > 0)) return null;
  return Math.min(ATR_MAX, Math.max(ATR_MIN, rate * 2));
}

function baseConfirmed(candidate, market) {
  if (typeof candidate?.baselineConfirmed === "boolean") return candidate.baselineConfirmed;
  const technical = candidate?.technical;
  return market?.regime !== "risk-off" && market?.regime !== "unknown" && candidate?.momentumAligned === true &&
    candidate?.verticalMove !== true && technical?.aligned === true && technical?.structure === true &&
    technical?.volumeConfirmed === true && candidate?.plan?.valid === true && candidate?.externalCheck?.status !== "divergent";
}

function relaxedTechnical(def, technical) {
  const state = entryTechnicalState(technical, def.entryOptions);
  return { ...technical, aligned: state.aligned, structure: state.structure, volumeConfirmed: state.volumeConfirmed };
}

function relaxedConfirmed(def, item, market, now) {
  if (market?.regime === "risk-off" || market?.regime === "unknown") return false;
  if ((market?.health?.entryReady ?? market?.health?.ok) === false) return false;
  if (item.momentumAligned !== true || item.verticalMove === true || item.plan?.valid !== true) return false;
  if (item.externalCheck?.status === "divergent" || item.eligible === false) return false;
  if (trustForMarket(market, item.symbol, now).status === "block") return false;
  const state = entryTechnicalState(item.technical, def.entryOptions);
  return state.aligned && state.structure && state.volumeConfirmed;
}

function pickCandidate(def, market, cash, entryAllowed = true, now = Date.now()) {
  if (!entryAllowed || market?.regime === "unknown") return null;
  if ((market?.health?.entryReady ?? market?.health?.ok) === false) return null;
  if (def.regimeFilter === "risk-on" && market.regime !== "risk-on") return null;
  const source = def.entryOptions
    ? (Array.isArray(market?.candidatePool) ? market.candidatePool : [])
    : (Array.isArray(market?.candidates) ? market.candidates : []);
  for (const item of source) {
    if (!item?.quote || !item.symbol) continue;
    if (def.stopMode === "atr" && stopRateFor(def, item.symbol, market, now) === null) continue;
    if (def.entryOptions) {
      if (!relaxedConfirmed(def, item, market, now)) continue;
      const tracked = market?.tracked?.[item.symbol] || null;
      const technical = relaxedTechnical(def, item.technical);
      const rule = assessPaperEntry({ candles: tracked?.candles || [], technical, quote: item.quote,
        verticalMove: item.verticalMove, now, ...def.entryOptions });
      if (rule.action !== "allow") continue;
      if (!(quoteEconomics(item.quote, cash)?.net >= MIN_NET_PROFIT_EUR)) continue;
      return { ...item, technical, ...(tracked?.setupStudy ? { setupStudy: tracked.setupStudy } : {}), entryRule: rule,
        baselineConfirmed: true, confirmed: true };
    }
    if (def.engine === "early") {
      if (!baseConfirmed(item, market)) continue;
      if (!(quoteEconomics(item.quote, cash)?.net >= MIN_NET_PROFIT_EUR)) continue;
      return item;
    }
    if (!item.confirmed) continue;
    if (market.entryPolicyVersion !== ENTRY_RULE_VERSION ||
        (item.entryRule?.action === "allow" && quoteEconomics(item.quote, cash)?.net >= MIN_NET_PROFIT_EUR)) return item;
  }
  return null;
}

function approvedFor(market) {
  return market?.universe ? new Set(market.universe.decisions.filter((item) => !item.reasons.length).map((item) => item.symbol)) : undefined;
}

function makeSignal(def, candidate, market, now) {
  const quote = candidate.quote;
  const entry = quote.ask * 1.003;
  const stopRate = stopRateFor(def, candidate.symbol, market, now);
  if (stopRate === null) return null;
  const stop = entry * (1 - stopRate);
  const sizing = volatilityPositionSize({ cash: candidate.cash, entry, stop, riskPct: def.riskPct,
    feeRate: FEE, maxAllocationPct: def.maxAllocationPct ?? 1 });
  const allocation = sizing.allocation;
  const entryQuote = cleanQuote(quote);
  const review = cleanReview(buildBotReview({ eventType: "published", symbol: candidate.symbol, candidate, market, state: { paused: false }, at: now }));
  const signal = {
    symbol: candidate.symbol, entry, entryLow: entry * 0.996, stop, target: entry * (1 + TARGET_PCT), allocation,
    expiresAt: now + 30 * 60000, confirmed: true,
    rationale: def.entryOptions
      ? `Proefvariant "${def.name}": ${def.rule}`
      : "Zelfde paperregels; gesloten 5m/15m-candles met steun vanuit 1u/4u/1d, uitbraak/retest bevestigd en volume minstens 1,5× de vergelijkingsperiode.",
    sourceAt: Number(quote?.at) || now, regime: market.regime
  };
  if (def.engine !== "early" && candidate.entryRule) signal.entryRule = candidate.entryRule;
  if (entryQuote) signal.entryQuote = entryQuote;
  if (review) signal.review = review;
  return signal;
}

function tryPublish(def, item, candidate, market, now) {
  const cash = item.cash;
  const signal = makeSignal(def, { ...candidate, cash }, market, now);
  if (!signal || !(signal.allocation > 0)) return false;
  const ledger = { version: 2, mode: "paper", cash, initialCash: item.initialCash, realized: item.realized,
    wins: item.wins, losses: item.losses, paused: false, pending: null, position: null, events: [] };
  try {
    const next = publish(ledger, signal, now, approvedFor(market));
    const pending = cleanPending(next.pending);
    if (!pending) return false;
    item.pending = pending;
    item.blocked = null;
    return true;
  } catch { return false; }
}

function ledgerFor(item) {
  return { version: 2, mode: "paper", cash: item.cash, initialCash: item.initialCash, realized: item.realized,
    wins: item.wins, losses: item.losses, paused: false, pending: item.pending, position: item.position, events: [] };
}

function netAtFee(entry, exit, allocation, fee) {
  const units = allocation / (entry * (1 + fee));
  return units * exit * (1 - fee) - allocation;
}

function addClosedTrade(item, beforePosition, event, market, quote, now) {
  const entry = Number(event.entry ?? beforePosition.entry), exit = Number(event.price), allocation = Number(beforePosition.allocation);
  const units = Number(event.units ?? beforePosition.units), net = Number(event.net);
  if (![entry, exit, allocation, units, net].every(Number.isFinite) || !(entry > 0) || !(exit > 0)) return;
  const fees = isNum(event.entryFee) && isNum(event.exitFee) ? event.entryFee + event.exitFee : 0;
  const entryQuote = beforePosition.entryQuote || null, fillQuote = beforePosition.fillQuote || null;
  const decisionAt = beforePosition.publishedAt ?? beforePosition.openedAt;
  const openedAt = beforePosition.openedAt;
  const riskRate = lossRateFor(entry, beforePosition.stop, FEE);
  const metrics = {
    allocationPct: item.initialCash > 0 ? (allocation / item.initialCash) * 100 : null,
    stopRatePct: entry > 0 ? (1 - beforePosition.stop / entry) * 100 : null,
    riskAtStopEur: riskRate !== null ? allocation * riskRate : null,
    decisionAt, decisionAsk: entryQuote?.ask ?? null,
    latencyMs: isNum(openedAt) && isNum(decisionAt) ? openedAt - decisionAt : null,
    decisionToFillPct: entryQuote?.ask > 0 ? (entry / entryQuote.ask - 1) * 100 : null,
    spreadAtDecisionPct: entryQuote ? spreadPct(entryQuote.bid, entryQuote.ask) : null,
    spreadAtFillPct: fillQuote ? spreadPct(fillQuote.bid, fillQuote.ask) : null,
    spreadAtExitPct: quote ? spreadPct(quote.bid, quote.ask) : null,
    holdMs: isNum(now) && isNum(openedAt) ? now - openedAt : null,
    feeRate: FEE, lowFeeRate: SHADOW_EVAL.feeLow, stressFeeRate: SHADOW_EVAL.feeStress
  };
  const review = cleanReview(buildBotReview({ eventType: "closed", symbol: beforePosition.symbol, reason: event.reason,
    previous: beforePosition.review || null, market, state: { paused: false }, at: now }));
  const trade = { symbol: beforePosition.symbol, openedAt, closedAt: now, entry, exit, net,
    netLowFee: netAtFee(entry, exit, allocation, SHADOW_EVAL.feeLow),
    netStressFee: netAtFee(entry, exit, allocation, SHADOW_EVAL.feeStress), fees, reason: String(event.reason || "closed"),
    regime: ["risk-on", "neutral", "risk-off", "unknown"].includes(beforePosition.regime) ? beforePosition.regime : (market?.regime || "unknown"),
    ...(review ? { review } : {}), metrics: cleanMetrics(metrics) };
  item.trades = [...item.trades, cleanTrade(trade)].filter(Boolean).slice(-SHADOW_MAX_TRADES);
  item.tradesCount += 1;
  const today = dayKey(now);
  item.day = item.day?.day === today ? { day: today, net: item.day.net + net } : { day: today, net };
}

function applyObserveResult(item, beforePending, beforePosition, result, quote, market, now) {
  const events = Array.isArray(result.events) ? result.events : [];
  const opened = events.find((event) => event.type === "opened");
  const closed = events.find((event) => event.type === "closed");
  item.cash = result.cash; item.realized = result.realized; item.wins = result.wins; item.losses = result.losses;
  item.pending = cleanPending(result.pending);
  item.position = cleanPosition(result.position);
  if (opened && item.position && quote) {
    const fillQuote = cleanQuote(quote);
    if (fillQuote) item.position.fillQuote = fillQuote;
    item.position = cleanPosition(item.position);
  }
  if (closed && beforePosition) addClosedTrade(item, beforePosition, closed, market, quote, now);
  return events.length > 0;
}

function stepVariant(def, item, market, state, now, entryAllowed = true) {
  let changed = false;
  const symbol = item.position?.symbol || item.pending?.symbol;
  if (item.position && def.trailPct) {
    const quote = getQuote(market, item.position.symbol);
    if (freshQuote(quote, now)) {
      const entry = item.position.entry;
      const priorHigh = isNum(item.position.highWater) && item.position.highWater >= entry ? item.position.highWater : entry;
      const highWater = Math.max(priorHigh, Number(quote.bid));
      const nextStop = highWater > entry
        ? Math.max(item.position.stop, highWater * (1 - def.trailPct)) : item.position.stop;
      if (highWater !== priorHigh || Math.abs(nextStop - item.position.stop) > 1e-12) {
        item.position = cleanPosition({ ...item.position, highWater, stop: nextStop });
        changed = true;
      }
    }
  }
  if (symbol) {
    const quote = getQuote(market, symbol);
    if (!quote) {
      if (!item.position && item.pending && now >= item.pending.expiresAt) {
        const result = observe(ledgerFor(item), null, now);
        changed = applyObserveResult(item, item.pending, item.position, result, null, market, now) || changed;
      }
    } else {
      const candidate = candidateFor(market, symbol);
      let valid = market.regime === "risk-off" ? false : market.regime === "unknown" ? undefined : quoteValidity(candidate);
      // The trend-hold variant ignores a trend break during its first minutes;
      // the hard stop, target and 72-hour limit still close the position.
      if (item.position && def.trendBreakMinHoldMs && valid === false &&
          now - item.position.openedAt < def.trendBreakMinHoldMs) {
        valid = undefined;
      }
      if (!item.position) {
        const entryUnready = !entryAllowed || (market.health?.entryReady ?? market.health?.ok) === false;
        const entryRejected = candidate?.eligible === false || candidate?.externalCheck?.status === "divergent";
        const ruleValid = def.engine === "early" ? true : (item.pending?.entryRule ? checkPendingEntry(item.pending.entryRule, candidate, quote, now, def.entryOptions) : true);
        if (entryUnready) valid = undefined;
        else if (entryRejected || valid === false || ruleValid === false) valid = false;
        else if (ruleValid !== true) valid = undefined;
      }
      const beforePending = item.pending, beforePosition = item.position;
      const result = observe(ledgerFor(item), { ...quote, symbol, valid }, now);
      changed = applyObserveResult(item, beforePending, beforePosition, result, { ...quote, symbol }, market, now) || changed;
    }
  }
  if (item.position || item.pending) {
    if (item.blocked) { item.blocked = null; changed = true; }
    return changed;
  }
  if (!item.finishedAt) {
    const reason = finishReasonFor(item, now, state.since);
    if (reason) { item.finishedAt = now; item.finishReason = reason; changed = true; }
  }
  if (item.finishedAt) { if (item.blocked) { item.blocked = null; changed = true; } return changed; }
  const limit = lossLimit(def, item, now);
  if (item.blocked !== limit) { item.blocked = limit; changed = true; }
  if (limit) {
    if (limit === "total-loss") { item.finishedAt = now; item.finishReason = "total-loss"; changed = true; }
    return changed;
  }
  const candidate = pickCandidate(def, market, item.cash, entryAllowed, now);
  if (candidate && tryPublish(def, item, candidate, market, now)) changed = true;
  return changed;
}

// Run one market scan for every proefportfolio using the same paper rules. The
// official paperbot state is never read or changed here.
export function updateShadowPortfolios(value, market = {}, now = Date.now(), { entryAllowed = true } = {}) {
  const next = normalizeShadowPortfolios(value);
  let changed = !(value?.version === SHADOW_STATE_VERSION && isNum(value?.since));
  if (!next.since) next.since = now;
  for (const def of SHADOW_PORTFOLIOS) {
    if (stepVariant(def, next.items[def.id], market, next, now, entryAllowed)) changed = true;
  }
  next.updatedAt = changed ? now : next.updatedAt;
  return next;
}

function summarizeItem(def, item, base, quotes, now) {
  const pos = item.position;
  const rawQuote = pos ? (quotes instanceof Map ? quotes.get(pos.symbol) : quotes?.[pos.symbol]) : null;
  const mark = rawQuote && !rawQuote.stale && isNum(rawQuote.bid) && rawQuote.bid > 0 ? rawQuote.bid : null;
  const positionValue = pos ? (mark !== null ? pos.units * mark * (1 - FEE) : pos.allocation) : 0;
  const equity = item.cash + positionValue;
  const netPnl = equity - item.initialCash;
  const openPnl = pos ? positionValue - pos.allocation : 0;
  const evaluation = evaluateTrades(item.trades);
  const finished = Boolean(item.finishedAt);
  const verdict = finished && evaluation.status === "te weinig trades" ? "onbeslist" : evaluation.verdict;
  const curve = buildEquityCurve({ initialCash: item.initialCash, trades: item.trades,
    openValue: pos ? equity : null, since: base.since || item.trades[0]?.openedAt || now, now });
  const execution = aggregateExecution(item.trades);
  const reviewOutcomes = summarizeReviewEntries(item.trades.map((trade) => ({
    review: trade.review, verdict: trade.net > 0.0000001 ? "win" : trade.net < -0.0000001 ? "loss" : "flat"
  })));
  return {
    id: def.id, name: def.name, rule: def.rule, engine: def.engine,
    riskPct: round(def.riskPct * 100, 1),
    maxAllocationPct: isNum(def.maxAllocationPct) ? round(def.maxAllocationPct * 100, 0) : null,
    stopMode: def.stopMode || "fixed",
    trailPct: isNum(def.trailPct) ? round(def.trailPct * 100, 2) : null,
    trendBreakMinHoldMin: isNum(def.trendBreakMinHoldMs) ? round(def.trendBreakMinHoldMs / 60000, 0) : null,
    maxDailyLoss: isNum(def.maxDailyLoss) ? round(def.maxDailyLoss * 100, 1) : null,
    maxTotalLoss: isNum(def.maxTotalLoss) ? round(def.maxTotalLoss * 100, 1) : null,
    initialCash: round(item.initialCash, 2), cash: round(item.cash, 2), equity: round(equity, 2),
    realized: round(item.realized, 2), netPnl: round(netPnl, 2),
    roiPct: item.initialCash > 0 ? round((netPnl / item.initialCash) * 100, 2) : 0,
    tradesCount: item.tradesCount, wins: item.wins, losses: item.losses,
    blocked: item.blocked, blockedLabel: item.blocked ? BLOCK_LABELS[item.blocked] || item.blocked : null,
    finishReason: item.finishReason || null, finishLabel: item.finishReason ? FINISH_LABELS[item.finishReason] || item.finishReason : null,
    evaluation: { ...evaluation, verdict, finished, finishReason: item.finishReason || null, finishLabel: item.finishReason ? FINISH_LABELS[item.finishReason] || item.finishReason : null },
    drawdownPct: maxDrawdownPct(curve), curve: curve.map((point) => ({ at: point.at, value: round(point.value, 4) })),
    regimes: summarizeRegimes(item.trades), execution, reviewOutcomes,
    position: pos ? {
      symbol: pos.symbol, entry: pos.entry, stop: pos.stop, target: pos.target, openedAt: pos.openedAt, mark,
      openPnl: round(openPnl, 2), openPnlPct: pos.allocation > 0 ? round((openPnl / pos.allocation) * 100, 2) : 0
    } : null,
    pending: item.pending ? { symbol: item.pending.symbol, entryLow: item.pending.entryLow, entry: item.pending.entry, expiresAt: item.pending.expiresAt } : null,
    trades: item.trades.slice(-5).reverse().map((trade) => ({
      symbol: trade.symbol, openedAt: trade.openedAt, closedAt: trade.closedAt, entry: trade.entry, exit: trade.exit,
      net: round(trade.net, 2), netLowFee: round(trade.netLowFee, 2), netStressFee: round(trade.netStressFee, 2), reason: trade.reason, regime: trade.regime || null
    }))
  };
}

export function summarizeShadowPortfolios(value, quotes = new Map(), now = Date.now()) {
  const base = normalizeShadowPortfolios(value);
  const items = SHADOW_PORTFOLIOS.map((def) => summarizeItem(def, base.items[def.id], base, quotes, now));
  const start = base.since || now;
  const benchmark = {
    id: "cash", name: "Contant (nulmeting)", rule: `Geen trades; €${SHADOW_INITIAL_CASH} blijft contant.`, engine: "cash",
    initialCash: SHADOW_INITIAL_CASH, equity: SHADOW_INITIAL_CASH, cash: SHADOW_INITIAL_CASH, realized: 0, netPnl: 0, roiPct: 0,
    tradesCount: 0, wins: 0, losses: 0, drawdownPct: 0, curve: [{ at: start, value: SHADOW_INITIAL_CASH }, { at: now, value: SHADOW_INITIAL_CASH }],
    evaluation: { n: 0, mean: null, lower: null, upper: null, status: "nulmeting", verdict: "nulmeting", finished: false, finishReason: null, finishLabel: null }
  };
  return {
    version: SHADOW_STATE_VERSION, since: base.since || null, updatedAt: base.updatedAt || null, items, benchmark,
    minTrades: SHADOW_EVAL.minTrades, maxTrades: SHADOW_EVAL.maxTrades, maxDays: SHADOW_EVAL.maxDays, evaluationRule: SHADOW_EVAL.rule
  };
}

export { SHADOW_EVAL, entryLabel };
